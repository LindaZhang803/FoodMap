const mongoose = require("mongoose");
const sharp = require("sharp");

const User = require("../../accounts/models/User");

const Restaurant = require(
  "../../restaurants/models/Restaurant"
);

const Post = require("../models/Post");
const PostLike = require("../models/PostLike");
const { addPostNotification } = require("../../notifications/services/notificationService");
const { readDishRanking } = require('../../feed/recommendations/readDishRanking');
const {
  SPICINESS_COMPATIBILITY,
  SPICINESS_COMPATIBILITY_NOTE,
  getSpicinessCompatibility,
  resolveDishHeatSummary,
} = require('../../accounts/services/spicinessCompatibility');
const { readSpicinessQuestionnaire } = require('../../accounts/validators/spicinessQuestionnaire');

// =====================================================
// Configuration
// =====================================================

const MAX_PAGE_SIZE = 30;
const DEFAULT_PAGE_SIZE = 12;

const PHOTO_PREFIX = "/api/posts/photos/";

const REVIEW_PHOTO_PATTERN =
  /^\/api\/review-photos\/([a-f0-9]{24})\/image$/i;

const ID_PATTERN = /^[a-f0-9]{24}$/i;

// =====================================================
// 1. Persistent Post Photo Model
// =====================================================

const postPhotoSchema = new mongoose.Schema(
  {
    postId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Post",
      default: null,
      index: true,
    },

    sourceReviewPhotoId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ReviewPhoto",
      default: null,
      index: true,
    },

    data: {
      type: Buffer,
      required: true,
      select: false,
    },

    contentType: {
      type: String,
      enum: ["image/jpeg"],
      default: "image/jpeg",
    },
  },
  {
    timestamps: true,
    collection: "post_photos",
  }
);

const PostPhoto =
  mongoose.models.PostPhoto ||
  mongoose.model(
    "PostPhoto",
    postPhotoSchema
  );

// =====================================================
// 2. Errors
// =====================================================

class PostError extends Error {
  constructor(status, message) {
    super(message);

    this.name = "PostError";
    this.status = status;
  }
}

// =====================================================
// 3. Validate ObjectId
// =====================================================

function requireId(
  value,
  label = "ID"
) {
  if (
    typeof value !== "string" ||
    !ID_PATTERN.test(value)
  ) {
    throw new PostError(
      400,
      `Invalid ${label}.`
    );
  }

  return value;
}

// =====================================================
// 4. Validate Text
// =====================================================

function requireText(
  value,
  label,
  maxLength
) {
  if (typeof value !== "string") {
    throw new PostError(
      400,
      `${label} is required.`
    );
  }

  const text = value.trim();

  if (
    !text ||
    text.length > maxLength
  ) {
    throw new PostError(
      400,
      `${label} must contain 1–${maxLength} characters.`
    );
  }

  return text;
}

// =====================================================
// 5. Convert MongoDB Binary Data to Buffer
// =====================================================

function toImageBuffer(data) {
  if (!data) {
    throw new PostError(
      400,
      "The selected review photo contains no image data."
    );
  }

  if (Buffer.isBuffer(data)) {
    return data;
  }

  if (
    typeof data.value === "function"
  ) {
    try {
      const value = data.value(true);

      if (Buffer.isBuffer(value)) {
        return value;
      }

      if (value instanceof Uint8Array) {
        return Buffer.from(value);
      }
    } catch {
      // Continue checking supported formats.
    }
  }

  if (data instanceof Uint8Array) {
    return Buffer.from(data);
  }

  if (Buffer.isBuffer(data.buffer)) {
    return data.buffer;
  }

  if (
    data.buffer instanceof Uint8Array
  ) {
    return Buffer.from(data.buffer);
  }

  if (
    data.buffer instanceof ArrayBuffer
  ) {
    return Buffer.from(data.buffer);
  }

  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }

  throw new PostError(
    400,
    "The selected review photo could not be read."
  );
}

// =====================================================
// 6. Pagination Cursor
// =====================================================

function readCursor(value) {
  if (!value) {
    return 0;
  }

  try {
    const decoded = JSON.parse(
      Buffer.from(
        String(value),
        "base64url"
      ).toString("utf8")
    );

    if (
      !Number.isSafeInteger(decoded.offset) ||
      decoded.offset < 0 ||
      decoded.offset > 1000000
    ) {
      throw new Error(
        "Invalid cursor"
      );
    }

    return decoded.offset;
  } catch {
    throw new PostError(
      400,
      "Invalid pagination cursor."
    );
  }
}

function makeCursor(offset) {
  return Buffer.from(
    JSON.stringify({
      offset,
    }),
    "utf8"
  ).toString("base64url");
}

// =====================================================
// 7. Geographic Distance
// =====================================================

function distanceExpression(
  latitude,
  longitude
) {
  const latitude1 = {
    $degreesToRadians: latitude,
  };

  const latitude2 = {
    $degreesToRadians:
      "$restaurant.latitude",
  };

  const longitudeDifference = {
    $degreesToRadians: {
      $subtract: [
        "$restaurant.longitude",
        longitude,
      ],
    },
  };

  const cosine = {
    $add: [
      {
        $multiply: [
          {
            $sin: latitude1,
          },
          {
            $sin: latitude2,
          },
        ],
      },

      {
        $multiply: [
          {
            $cos: latitude1,
          },
          {
            $cos: latitude2,
          },
          {
            $cos: longitudeDifference,
          },
        ],
      },
    ],
  };

  return {
    $multiply: [
      6371,

      {
        $acos: {
          $max: [
            -1,

            {
              $min: [
                1,
                cosine,
              ],
            },
          ],
        },
      },
    ],
  };
}

// =====================================================
// 8. Read Review and Dish Models
// =====================================================

function getReviewModels() {
  return {
    Review:
      mongoose.models.Review || null,

    Dish:
      mongoose.models.Dish || null,

    ReviewPhoto:
      mongoose.models.ReviewPhoto || null,
  };
}

// =====================================================
// 9. Read Original Review and Dish
// =====================================================

async function getPostReviewData(post) {
  const {
    Review,
    Dish,
  } = getReviewModels();

  if (!Review) {
    throw new PostError(
      503,
      "Reviews module is not initialized."
    );
  }

  const authorId =
    post.authorId?._id ||
    post.authorId;

  const restaurantId =
    post.restaurantId?._id ||
    post.restaurantId;

  if (
    !post.reviewId ||
    !authorId ||
    !restaurantId
  ) {
    return {
      review: null,
      dish: null,
    };
  }

  // The review must belong to the post's
  // original author and restaurant.

  const review = await Review.findOne({
    _id: post.reviewId,
    userId: authorId,
    restaurantId,
  })
    .select(
      "_id userId restaurantId dishId reviewType rating comment spicinessRating"
    )
    .lean();

  if (!review) {
    return {
      review: null,
      dish: null,
    };
  }

  let dish = null;

  if (
    review.reviewType === "dish" &&
    review.dishId &&
    Dish
  ) {
    dish = await Dish.findOne({
      _id: review.dishId,
      restaurantId,
    })
      .select(
        "_id restaurantId name medianSpiciness spicinessRatingCount"
      )
      .lean();
  }

  return {
    review,
    dish: dish || null,
  };
}

// =====================================================
// 10. Normalize Post
// =====================================================

function normalizePost(
  record,
  liked = false
) {
  const author =
    record.author ||
    record.authorId;

  const restaurant =
    record.restaurant ||
    record.restaurantId;

  const review =
    record.review || null;

  const dish =
    record.dish || null;

  const imageUrls =
    Array.isArray(record.imageUrls)
      ? record.imageUrls
      : [];

  const reviewRating =
    review?.rating != null &&
    Number.isFinite(
      Number(review.rating)
    )
      ? Number(review.rating)
      : null;

  return {
    // ================================================
    // Post Identity
    // ================================================

    id: String(record._id),

    title: record.title,

    caption:
      record.caption || "",

    // ================================================
    // Images
    // ================================================

    imageUrls,

    coverImageUrl:
      imageUrls[0] || null,

    coverAspectRatio:
      Number(record.coverAspectRatio) || 1,

    // ================================================
    // Author
    // ================================================

    author: {
      id: author?._id
        ? String(author._id)
        : null,

      username:
        author?.username ||
        "FoodMap User",

      avatarUrl:
        author?.profileImage || null,
    },

    // ================================================
    // Restaurant
    // ================================================

    restaurant: {
      id: restaurant?._id
        ? String(restaurant._id)
        : null,

      name:
        restaurant?.name ||
        "Restaurant",

      cuisineType:
        restaurant?.cuisineType ||
        "Unknown",

      latitude:
        restaurant?.latitude ?? null,

      longitude:
        restaurant?.longitude ?? null,
    },

    // ================================================
    // Original Review
    // ================================================

    reviewId:
      String(record.reviewId),

    review: review
      ? {
          id:
            String(review._id),

          reviewType:
            review.reviewType,

          rating:
            reviewRating,

          spicinessRating:
            review.spicinessRating ?? null,

          comment:
            review.comment || "",
        }
      : null,

    // ================================================
    // Associated Dish
    // ================================================

    dish: dish
      ? {
          id:
            String(dish._id),

          restaurantId:
            String(dish.restaurantId),

          name:
            dish.name || "Dish",
        }
      : null,

    // ================================================
    // Likes
    // ================================================

    likeCount:
      Number(record.likeCount) || 0,

    likedByMe:
      Boolean(liked),

    // ================================================
    // Nearby Distance
    // ================================================

    distanceKm:
      record.distanceKm != null &&
      Number.isFinite(
        Number(record.distanceKm)
      )
        ? Number(record.distanceKm)
        : null,

    // ================================================
    // Timestamps
    // ================================================

    createdAt:
      record.createdAt,

    updatedAt:
      record.updatedAt,
  };
}

// =====================================================
// 11. Read User Likes
// =====================================================

async function getLikedIds(
  posts,
  userId
) {
  if (
    !userId ||
    posts.length === 0
  ) {
    return new Set();
  }

  const likes = await PostLike.find({
    userId,

    postId: {
      $in: posts.map(
        (post) => post._id
      ),
    },
  })
    .select("postId")
    .lean();

  return new Set(
    likes.map(
      (like) =>
        String(like.postId)
    )
  );
}

// =====================================================
// 12. Attach Reviews to Post Records
// =====================================================

async function attachReviewData(posts) {
  if (
    !Array.isArray(posts) ||
    posts.length === 0
  ) {
    return [];
  }

  // Read all review data in parallel.
  // Each review and dish is verified against
  // its corresponding post.

  return Promise.all(
    posts.map(async (post) => {
      const {
        review,
        dish,
      } = await getPostReviewData(post);

      return {
        ...post,
        review,
        dish,
      };
    })
  );
}

// =====================================================
// 13. List Public Posts
// =====================================================

async function listPosts({
  category = "forYou",
  limit = DEFAULT_PAGE_SIZE,
  cursor,
  userId = null,
  latitude,
  longitude,
} = {}) {
  // ================================================
  // Validate Category
  // ================================================

  if (
    ![
      "forYou",
      "nearby",
      "trending",
    ].includes(category)
  ) {
    throw new PostError(
      400,
      "Invalid feed category."
    );
  }

  // ================================================
  // Validate Page Size
  // ================================================

  const pageSize = Number(limit);

  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE
  ) {
    throw new PostError(
      400,
      `Limit must be between 1 and ${MAX_PAGE_SIZE}.`
    );
  }

  const offset = readCursor(cursor);

  let lat = null;
  let lon = null;

  // ================================================
  // Nearby Location Validation
  // ================================================

  if (category === "nearby") {
    lat = Number(latitude);
    lon = Number(longitude);

    if (
      latitude == null ||
      longitude == null ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      throw new PostError(
        400,
        "Valid latitude and longitude are required for Nearby."
      );
    }
  }

  // ================================================
  // For You Preferences
  // ================================================

  let cuisines = [];
  let spicinessAnswers;

  if (
    category === "forYou" &&
    userId
  ) {
    const user = await User.findById(
      userId
    )
      .select("favoriteCuisines spicinessQuestionnaire")
      .lean();

    const questionnaire = readSpicinessQuestionnaire(user?.spicinessQuestionnaire);
    spicinessAnswers = questionnaire?.answers ?? null;
    cuisines =
      Array.isArray(
        user?.favoriteCuisines
      )
        ? user.favoriteCuisines
            .filter(
              (value) =>
                typeof value === "string"
            )
            .map(
              (value) =>
                value.trim().toLowerCase()
            )
            .filter(Boolean)
        : [];
  }

  // ================================================
  // Aggregation
  // ================================================

  const pipeline = [
    {
      $match: {
        status: "published",
      },
    },

    {
      $lookup: {
        from: User.collection.name,
        localField: "authorId",
        foreignField: "_id",
        as: "author",
      },
    },

    {
      $unwind: "$author",
    },

    {
      $lookup: {
        from: Restaurant.collection.name,
        localField: "restaurantId",
        foreignField: "_id",
        as: "restaurant",
      },
    },

    {
      $unwind: "$restaurant",
    },
  ];

  // ================================================
  // For You
  // ================================================

  let spicinessByDish;
  if (category === 'forYou' || category === 'trending') {
    const { Dish, Review } = getReviewModels();
    const ranked = await readDishRanking({
      Dish, Review, Restaurant, User, connection: mongoose.connection, userId, mode: category,
      favoriteCuisines: category === 'forYou' ? cuisines : undefined,
      spicinessAnswers
    });
    if (category === 'forYou') {
      spicinessByDish = new Map(
        ranked.map(({ dish, spicinessCompatibility }) => [dish.id, spicinessCompatibility])
      );
    }
    pipeline.push(
      { $lookup: { from: Review.collection.name, localField: 'reviewId', foreignField: '_id', as: '_rankingReview' } },
      { $addFields: { _rankingDish: { $arrayElemAt: ['$_rankingReview.dishId', 0] } } },
      { $addFields: { recommendationScore: ranked.length ? { $switch: {
        branches: ranked.map(item => ({ case: { $eq: [{ $toString: '$_rankingDish' }, item.dish.id] }, then: item.score })),
        default: 0
      } } : 0 } }
    );
  }

  if (category === "forYou") {
    pipeline.push({
      $addFields: {
        preferenceMatch: {
          $cond: [
            {
              $in: [
                {
                  $toLower: {
                    $ifNull: [
                      "$restaurant.cuisineType",
                      "",
                    ],
                  },
                },

                cuisines,
              ],
            },

            1,
            0,
          ],
        },
      },
    });

    pipeline.push({
      $sort: {
        recommendationScore: -1,
        preferenceMatch: -1,
        createdAt: -1,
        _id: -1,
      },
    });
  }

  // ================================================
  // Trending
  // ================================================

  if (category === "trending") {
    pipeline.push({
      $sort: {
        recommendationScore: -1,
        likeCount: -1,
        createdAt: -1,
        _id: -1,
      },
    });
  }

  // ================================================
  // Nearby
  // ================================================

  if (category === "nearby") {
    // Do not pass null coordinates to
    // trigonometric MongoDB operators.

    pipeline.push({
      $addFields: {
        hasCoordinates: {
          $and: [
            {
              $isNumber:
                "$restaurant.latitude",
            },
            {
              $isNumber:
                "$restaurant.longitude",
            },
          ],
        },
      },
    });

    pipeline.push({
      $addFields: {
        distanceKm: {
          $cond: [
            "$hasCoordinates",

            distanceExpression(
              lat,
              lon
            ),

            null,
          ],
        },
      },
    });

    // Restaurants with no usable coordinates
    // cannot be ranked by distance.
    // Exclude them from Nearby results.

    pipeline.push({
      $match: {
        hasCoordinates: true,
        distanceKm: {
          $ne: null,
        },
      },
    });

    pipeline.push({
      $sort: {
        distanceKm: 1,
        createdAt: -1,
        _id: -1,
      },
    });
  }

  // ================================================
  // Pagination
  // ================================================

  pipeline.push(
    {
      $skip: offset,
    },

    {
      $limit: pageSize + 1,
    }
  );

  const rows = await Post.aggregate(
    pipeline
  );

  const hasMore =
    rows.length > pageSize;

  const page = rows.slice(
    0,
    pageSize
  );

  // ================================================
  // Read Likes
  // ================================================

  const likedIds =
    await getLikedIds(
      page,
      userId
    );

  // ================================================
  // Attach Review and Dish Data
  // ================================================

  const enrichedPosts =
    await attachReviewData(page);

  // ================================================
  // Return Feed
  // ================================================

  return {
    items: enrichedPosts.map((post) => {
      const item = normalizePost(post, likedIds.has(String(post._id)));
      if (item.dish) {
        item.dish.spicinessCompatibility =
          spicinessByDish?.get(item.dish.id) ?? SPICINESS_COMPATIBILITY.UNKNOWN;
        item.dish.spicinessCompatibilityNote = SPICINESS_COMPATIBILITY_NOTE;
      }
      return item;
    }),

    nextCursor: hasMore
      ? makeCursor(
          offset + pageSize
        )
      : null,

    hasMore,
  };
}

// =====================================================
// 14. Get Post Details
// =====================================================

async function getPost(
  id,
  userId = null
) {
  requireId(
    id,
    "post ID"
  );

  // ================================================
  // Find Published Post
  // ================================================

  const post = await Post.findOne({
    _id: id,
    status: "published",
  })
    .populate(
      "authorId",
      "username profileImage"
    )
    .populate(
      "restaurantId",
      "name cuisineType latitude longitude"
    )
    .lean();

  if (!post) {
    throw new PostError(
      404,
      "Post not found."
    );
  }

  // ================================================
  // Verify Author and Restaurant Still Exist
  // ================================================

  if (
    !post.authorId?._id ||
    !post.restaurantId?._id
  ) {
    throw new PostError(
      404,
      "Post author or restaurant is unavailable."
    );
  }

  // ================================================
  // Read Original Review and Dish
  // ================================================

  const {
    review,
    dish,
  } = await getPostReviewData(post);

  post.review = review;
  post.dish = dish;

  // ================================================
  // Read Current User Like Status and Heat Preferences
  // ================================================

  const [likedIds, user] = await Promise.all([
    getLikedIds([post], userId),
    dish && userId ? User.findById(userId).select("spicinessQuestionnaire").lean() : null,
  ]);

  // ================================================
  // Return Full Post Details
  // ================================================

  const item = normalizePost(
    post,
    likedIds.has(
      String(post._id)
    )
  );
  if (item.dish) {
    const answers = readSpicinessQuestionnaire(user?.spicinessQuestionnaire)?.answers;
    const { median, sampleCount } = resolveDishHeatSummary(dish);
    item.dish.spicinessCompatibility = getSpicinessCompatibility(answers, median, sampleCount);
    item.dish.spicinessCompatibilityNote = SPICINESS_COMPATIBILITY_NOTE;
  }
  return item;
}

// =====================================================
// 15. Create Post from Existing Review
// =====================================================

async function createPost({
  userId,
  reviewId,
  title,
  caption = "",
}) {
  requireId(
    userId,
    "user ID"
  );

  requireId(
    reviewId,
    "review ID"
  );

  const safeTitle =
    requireText(
      title,
      "Title",
      120
    );

  if (
    typeof caption !== "string" ||
    caption.length > 2000
  ) {
    throw new PostError(
      400,
      "Caption must be 2000 characters or fewer."
    );
  }

  // ================================================
  // Load Existing Review Models
  // ================================================

  const {
    Review,
    ReviewPhoto,
  } = getReviewModels();

  if (
    !Review ||
    !ReviewPhoto
  ) {
    throw new PostError(
      503,
      "The Reviews module is not initialized."
    );
  }

  // ================================================
  // Verify Review Ownership
  // ================================================

  const review = await Review.findOne({
    _id: reviewId,
    userId,
  }).lean();

  if (!review) {
    throw new PostError(
      404,
      "Your published review was not found."
    );
  }

  // ================================================
  // Prevent Duplicate Posts
  // ================================================

  const existing =
    await Post.exists({
      reviewId,
    });

  if (existing) {
    throw new PostError(
      409,
      "A post already exists for this review."
    );
  }

  // ================================================
  // Read Review Photo URLs
  // ================================================

  const urls =
    Array.isArray(review.photoUrls)
      ? review.photoUrls
      : [];

  if (
    urls.length < 1 ||
    urls.length > 5
  ) {
    throw new PostError(
      400,
      "The review must contain 1–5 photos."
    );
  }

  const photoIds = urls.map(
    (url) => {
      const match =
        typeof url === "string"
          ? REVIEW_PHOTO_PATTERN.exec(
              url
            )
          : null;

      if (!match) {
        throw new PostError(
          400,
          "This review contains an unsupported photo URL."
        );
      }

      return match[1];
    }
  );

  // ================================================
  // Read Source Photos
  // ================================================

  const sourcePhotos =
    await ReviewPhoto.find({
      _id: {
        $in: photoIds,
      },

      userId,
    })
      .select("+data")
      .lean();

  const sourceMap = new Map(
    sourcePhotos.map(
      (photo) => [
        String(photo._id),
        photo,
      ]
    )
  );

  console.log("[Post Debug] Review ID:", String(review._id));

  console.log(
    "[Post Debug] Requested photo IDs:",
    photoIds
  );

  console.log(
    "[Post Debug] Found photos:",
    sourcePhotos.map(photo => ({
      id: String(photo._id),
      reviewId: photo.reviewId
        ? String(photo.reviewId)
        : null,
      status: photo.status,
    }))
  );

  // Review photos must be approved before becoming public post photos.
  // =====================================================
  // Validate Review Photos Before Publishing
  // =====================================================

  for (const photoId of photoIds) {
    const source = sourceMap.get(photoId);

    // Photo must exist and belong to this user.
    if (!source) {
      throw new PostError(
        400,
        "A review photo was not found or does not belong to your account."
      );
    }

    // Photo must be attached to the selected review.
    if (
      !source.reviewId ||
      String(source.reviewId) !== String(review._id)
    ) {
      throw new PostError(
        400,
        "A photo must belong to the selected review."
      );
    }

    // Pending photos cannot be published yet.
    if (source.status === "pending") {
      throw new PostError(
        400,
        "A review photo is still pending administrator approval."
      );
    }

    // Rejected photos cannot be published.
    if (source.status === "rejected") {
      throw new PostError(
        400,
        "A review photo was rejected. Please upload another photo."
      );
    }

    // Only approved photos can be published.
    if (source.status !== "approved") {
      throw new PostError(
        400,
        "A review photo has an invalid approval status."
      );
    }
  }

  // ================================================
  // Copy Persistent Photos
  // ================================================

  const copied = [];

  let post = null;

  try {
    let coverAspectRatio = 1;

    const now = new Date();

    for (
      const [index, photoId]
      of photoIds.entries()
    ) {
      const source =
        sourceMap.get(photoId);

      if (!source) {
        throw new PostError(
          400,
          "A review photo was not found or does not belong to your account."
        );
      }

      // ==============================================
      // Verify Photo Review Identity
      // ==============================================

      if (
        !source.reviewId ||
        String(source.reviewId) !== String(review._id)
      ) {
        throw new PostError(
          400,
          "A photo must belong to the selected review."
        );
      }

      // ==============================================
      // Reject Expired Temporary Photos
      // ==============================================

      if (
        source.expiresAt &&
        new Date(source.expiresAt) <= now
      ) {
        throw new PostError(
          400,
          "A review photo has expired. Please upload a new photo."
        );
      }

      // ==============================================
      // Convert Binary Data
      // ==============================================

      const imageBuffer =
        toImageBuffer(
          source.data
        );

      if (
        imageBuffer.length === 0
      ) {
        throw new PostError(
          400,
          "A review photo is empty."
        );
      }

      // ==============================================
      // Validate JPEG
      // ==============================================

      let metadata;

      try {
        metadata =
          await sharp(
            imageBuffer,
            {
              limitInputPixels:
                25000000,
            }
          ).metadata();
      } catch (error) {
        console.error(
          "[Post Photo Decode Failed]",
          error.message
        );

        throw new PostError(
          400,
          "The selected review contains an invalid photo."
        );
      }

      if (
        metadata.format !== "jpeg"
      ) {
        throw new PostError(
          400,
          "The review photo must be a JPEG image."
        );
      }

      // ==============================================
      // Calculate Cover Aspect Ratio
      // ==============================================

      if (index === 0) {
        const ratio =
          metadata.width &&
          metadata.height
            ? metadata.width /
              metadata.height
            : 1;

        coverAspectRatio =
          Math.max(
            0.5,
            Math.min(
              2,
              ratio
            )
          );
      }

      // ==============================================
      // Save Persistent Photo
      // ==============================================

      const photo =
        await PostPhoto.create({
          sourceReviewPhotoId: source._id,
          data: imageBuffer,

          contentType:
            "image/jpeg",
        });

      copied.push(photo);
    }

    // ================================================
    // Build Permanent Photo URLs
    // ================================================

    const persistentUrls =
      copied.map(
        (photo) =>
          `${PHOTO_PREFIX}${photo._id}`
      );

    // ================================================
    // Create Published Post
    // ================================================

    post = await Post.create({
      authorId: userId,

      restaurantId:
        review.restaurantId,

      reviewId,

      title: safeTitle,

      caption:
        caption.trim(),

      imageUrls:
        persistentUrls,

      coverAspectRatio,

      status: "published",
    });

    // ================================================
    // Link Permanent Photos to Post
    // ================================================

    await PostPhoto.updateMany(
      {
        _id: {
          $in: copied.map(
            (photo) => photo._id
          ),
        },
      },

      {
        $set: {
          postId: post._id,
        },
      }
    );

    // ================================================
    // Return Created Post
    // ================================================

    return await getPost(
      String(post._id),
      userId
    );
  } catch (error) {
    console.error(
      "[Post Creation Failed]",
      error
    );

    // ================================================
    // Roll Back Post
    // ================================================

    if (post) {
      try {
        await Post.deleteOne({
          _id: post._id,
        });
      } catch (cleanupError) {
        console.error(
          "[Post Cleanup Failed]",
          cleanupError
        );
      }
    }

    // ================================================
    // Roll Back Persistent Photos
    // ================================================

    if (
      copied.length > 0
    ) {
      try {
        await PostPhoto.deleteMany({
          _id: {
            $in: copied.map(
              (photo) =>
                photo._id
            ),
          },
        });
      } catch (cleanupError) {
        console.error(
          "[Post Photo Cleanup Failed]",
          cleanupError
        );
      }
    }

    // ================================================
    // Duplicate Post
    // ================================================

    if (
      error.code === 11000
    ) {
      throw new PostError(
        409,
        "A post already exists for this review."
      );
    }

    throw error;
  }
}

// =====================================================
// 16. Get Persistent Post Photo
// =====================================================

async function getPostPhoto(id) {
  requireId(id, "photo ID");

  const photo = await PostPhoto.findById(id)
    .select("+data")
    .lean();

  if (!photo || !photo.postId || !photo.data) {
    throw new PostError(404, "Photo not found.");
  }

  const published = await Post.findOne({
    _id: photo.postId,
    status: "published",
    imageUrls: `${PHOTO_PREFIX}${id}`,
  })
    .select("_id reviewId")
    .lean();

  if (!published || !published.reviewId) {
    throw new PostError(404, "Photo not found.");
  }

  const { ReviewPhoto } = getReviewModels();
  if (!ReviewPhoto) {
    throw new PostError(503, "The Reviews module is not initialized.");
  }

  const imageBuffer = toImageBuffer(photo.data);
  let approved = false;

  if (photo.sourceReviewPhotoId) {
    const original = await ReviewPhoto.findOne({
      _id: photo.sourceReviewPhotoId,
      reviewId: published.reviewId,
      status: "approved",
    }).select("_id").lean();

    approved = Boolean(original);
  } else {
    // Older posts have no source ID. Match their copied image bytes.
    const originals = await ReviewPhoto.find({
      reviewId: published.reviewId,
      status: "approved",
    }).select("+data").lean();

    approved = originals.some(original =>
      toImageBuffer(original.data).equals(imageBuffer)
    );
  }

  if (!approved) {
    throw new PostError(404, "Photo not found.");
  }

  return {
    data: imageBuffer,
    contentType: "image/jpeg",
  };
}

// =====================================================
// 17. Like / Unlike Post
// =====================================================

async function setPostLike({
  postId,
  userId,
  liked,
}) {
  requireId(
    postId,
    "post ID"
  );

  requireId(
    userId,
    "user ID"
  );

  if (
    typeof liked !== "boolean"
  ) {
    throw new PostError(
      400,
      "Invalid like operation."
    );
  }

  // ================================================
  // Verify Post Exists
  // ================================================

  const post =
    await Post.findOne({
      _id: postId,
      status: "published",
    });

  if (!post) {
    throw new PostError(
      404,
      "Post not found."
    );
  }

  // ================================================
  // Like Post
  // ================================================

  if (liked) {
    try {
      await PostLike.create({
        postId,
        userId,
      });
      await addPostNotification({
        recipientId: post.authorId,
        actorId: userId,
        postId: post._id,
      });
    } catch (error) {
      if (
        error.code !== 11000
      ) {
        throw error;
      }
    }
  } else {
    // ================================================
    // Unlike Post
    // ================================================

    await PostLike.deleteOne({
      postId,
      userId,
    });
  }

  // ================================================
  // Recalculate Likes
  // ================================================

  const count =
    await PostLike.countDocuments({
      postId,
    });

  await Post.updateOne(
    {
      _id: postId,
      status: "published",
    },

    {
      $set: {
        likeCount: count,
      },
    }
  );

  // ================================================
  // Read Current Like Status
  // ================================================

  const currentLike =
    await PostLike.exists({
      postId,
      userId,
    });

  return {
    postId,

    likedByMe:
      Boolean(currentLike),

    likeCount:
      count,
  };
}

// =====================================================
// 18. Delete Own Post
// =====================================================

async function deletePost({
  postId,
  userId,
}) {
  requireId(
    postId,
    "post ID"
  );

  requireId(
    userId,
    "user ID"
  );

  // ================================================
  // Verify Ownership
  // ================================================

  const post =
    await Post.findOne({
      _id: postId,
      authorId: userId,
    });

  if (!post) {
    throw new PostError(
      404,
      "Post not found or not owned by you."
    );
  }

  // ================================================
  // Delete Post
  // ================================================

  await Post.deleteOne({
    _id: postId,
    authorId: userId,
  });

  // ================================================
  // Delete Related Likes and Photos
  // ================================================

  const PostComment = mongoose.models.PostComment;
  const PostFavorite = mongoose.models.PostFavorite;

  await Promise.all([
    PostLike.deleteMany({ postId }),
    PostPhoto.deleteMany({ postId }),

    ...(PostComment
      ? [PostComment.deleteMany({ postId })]
      : []),

    ...(PostFavorite
      ? [PostFavorite.deleteMany({ postId })]
      : []),
  ]);

  return {
    deleted: true,
  };
}

// =====================================================
// 19. Exports
// =====================================================

module.exports = {
  PostError,

  listPosts,

  getPost,

  createPost,

  getPostPhoto,

  setPostLike,

  deletePost,
};

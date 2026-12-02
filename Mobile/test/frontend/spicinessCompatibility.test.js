import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import QuestionnaireRevisionContext from "../../src/modules/accounts/QuestionnaireRevisionContext";
import PostDetailScreen from "../../src/modules/posts/screens/PostDetailScreen";
import PostFeedScreen from "../../src/modules/posts/screens/PostFeedScreen";
import RestaurantDetailScreen from "../../src/modules/restaurants/screens/RestaurantDetailScreen";
import DishBrowserScreen from "../../src/modules/reviews/screens/DishBrowserScreen";

jest.mock("../../src/config/api", () => ({ API_ORIGIN: "http://foodmap.test" }));
jest.mock("../../src/modules/reviews/components/ReviewPanel", () => {
  const { useState } = require("react");
  const { TextInput } = require("react-native");
  return function ReviewPanel() {
    const [draft, setDraft] = useState("");
    return <TextInput accessibilityLabel="Review comment" value={draft} onChangeText={setDraft} />;
  };
});
jest.mock("../../src/modules/restaurants/components/PhotoUploadButton", () => () => null);

const token = "test-session";
const note = "Spiciness compatibility is based on community ratings and is not a medical or allergen safety guarantee.";
const restaurant = { _id: "r1", name: "Noodle House" };
const dish = {
  id: "d1",
  name: "Chili noodles",
  restaurantId: "r1",
  category: "main",
  averageRating: 4,
  reviewCount: 7,
  medianSpiciness: 5,
  spicinessRatingCount: 7,

  // Added: Spiciness Distribution
  spicinessDistribution: {
    level1: 0,
    level2: 0,
    level3: 0,
    level4: 0,
    level5: 7,
  },

  reviews: [],

    spicinessCompatibility: "Above Preference",
  spicinessCompatibilityNote: note,
};

const originalFetch = global.fetch;
let signedInCompatibility;

beforeEach(() => {
  signedInCompatibility = "Above Preference";
  global.fetch = jest.fn(async (url, options) => {
    const { pathname } = new URL(url);
    const signedIn = options?.headers?.Authorization === `Bearer ${token}`;
    const ratedDish = {
      ...dish,
      spicinessCompatibility: signedIn ? signedInCompatibility : "Unknown",
      spicinessCompatibilityNote: note,
    };
    const post = { id: "p1", title: "Lunch", restaurant, dish: ratedDish };
    const payloads = {
      "/api/restaurants/r1": restaurant,
      "/api/dishes": [ratedDish],
      "/api/dishes/d1": ratedDish,
      "/api/posts": {
        items: [
          post,
          { ...post, id: "p2", title: "Dinner" },
          { id: "p3", title: "Restaurant review", restaurant },
        ],
      },
      "/api/posts/p1": { post },
    };
    if (!Object.hasOwn(payloads, pathname)) {
      throw new Error(`Unexpected request: ${url}`);
    }
    return { ok: true, json: async () => payloads[pathname] };
  });
});

afterEach(() => {
  global.fetch = originalFetch;
});

test("dish list and detail display the signed-in label and reset to a guest result on logout", async () => {
  const { rerender } = render(
    <DishBrowserScreen restaurantId="r1" isAuthenticated authToken={token} />
  );
  expect(await screen.findByText("Above Preference")).toBeOnTheScreen();
  expect(screen.getByText(note)).toBeOnTheScreen();

fireEvent.press(screen.getByText("Chili noodles"));

expect(
  await screen.findByText("Median Spiciness")
).toBeOnTheScreen();

expect(
  screen.getByText("5 / 5")
).toBeOnTheScreen();

expect(
  screen.getByText("Above Preference")
).toBeOnTheScreen();

expect(
  screen.getByText(note)
).toBeOnTheScreen();

  rerender(<DishBrowserScreen restaurantId="r1" />);
  expect(screen.queryByText("Above Preference")).toBeNull();
  expect(await screen.findByText("Unknown")).toBeOnTheScreen();
});

test("the inline restaurant menu uses the signed-in compatibility result", async () => {
  const { rerender } = render(<RestaurantDetailScreen restaurantId="r1" token={token} />);
  expect(await screen.findByText("Above Preference")).toBeOnTheScreen();
  expect(screen.getByText(note)).toBeOnTheScreen();

  rerender(<RestaurantDetailScreen restaurantId="r1" />);
  expect(screen.queryByText("Above Preference")).toBeNull();
  expect(await screen.findByText("Unknown")).toBeOnTheScreen();
});

test("Home cards show each result with one community-rating note for the feed", async () => {
  const { rerender } = render(<PostFeedScreen token={token} />);
  expect(await screen.findAllByText("Above Preference")).toHaveLength(2);
  expect(screen.getAllByText(note)).toHaveLength(1);

  rerender(<PostFeedScreen />);
  expect(screen.queryByText("Above Preference")).toBeNull();
  expect(await screen.findAllByText("Unknown")).toHaveLength(2);
});

test("post detail displays the dish compatibility result beside its note", async () => {
  const { rerender } = render(<PostDetailScreen postId="p1" token={token} />);
  expect(await screen.findByText("Above Preference")).toBeOnTheScreen();
  expect(screen.getByText(note)).toBeOnTheScreen();

  rerender(<PostDetailScreen postId="p1" />);
  expect(screen.queryByText("Above Preference")).toBeNull();
  expect(await screen.findByText("Unknown")).toBeOnTheScreen();
});

function withQuestionnaireRevision(child, revision) {
  return (
    <QuestionnaireRevisionContext.Provider value={revision}>
      {child}
    </QuestionnaireRevisionContext.Provider>
  );
}

test("Home For You reloads compatibility when the questionnaire changes under the same token", async () => {
  const child = <PostFeedScreen token={token} />;
  const { rerender } = render(withQuestionnaireRevision(child, 1));
  expect(await screen.findAllByText("Above Preference")).toHaveLength(2);

  signedInCompatibility = "Within Preference";
  rerender(withQuestionnaireRevision(child, 2));

  expect(await screen.findAllByText("Within Preference")).toHaveLength(2);
  expect(screen.queryAllByText("Above Preference")).toHaveLength(0);
});

test("post detail keeps its comments while applying the latest questionnaire result", async () => {
  const onLoadComments = jest.fn(async () => [{ id: "c1", content: "Looks delicious!" }]);
  const child = <PostDetailScreen postId="p1" token={token} onLoadComments={onLoadComments} />;
  const { rerender } = render(withQuestionnaireRevision(child, 1));
  await screen.findByText("Looks delicious!");
  expect(screen.getByText("Above Preference")).toBeOnTheScreen();

  const fetchPost = global.fetch.getMockImplementation();
  let finishOlderRequest;
  signedInCompatibility = "Unknown";
  global.fetch.mockImplementationOnce((...args) => {
    const response = fetchPost(...args);
    return new Promise((resolve) => {
      finishOlderRequest = () => resolve(response);
    });
  });
  rerender(withQuestionnaireRevision(child, 2));
  expect(screen.queryByText("Looks delicious!")).toBeOnTheScreen();

  signedInCompatibility = "Within Preference";
  rerender(withQuestionnaireRevision(child, 3));
  await screen.findByText("Within Preference");
  await act(async () => finishOlderRequest());

  expect(screen.getByText("Within Preference")).toBeOnTheScreen();
  expect(screen.getByText("Looks delicious!")).toBeOnTheScreen();
  expect(onLoadComments).toHaveBeenCalledTimes(1);
});

test("the inline menu refreshes compatibility and keeps the selected category", async () => {
  const child = <RestaurantDetailScreen restaurantId="r1" token={token} />;
  const { rerender } = render(withQuestionnaireRevision(child, 1));
  expect(await screen.findByText("Above Preference")).toBeOnTheScreen();
  fireEvent.press(screen.getByRole("button", { name: "Main Dishes" }));

  signedInCompatibility = "Within Preference";
  rerender(withQuestionnaireRevision(child, 2));

  expect(await screen.findByText("Within Preference")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Main Dishes", selected: true })).toBeOnTheScreen();
});

test("an open dish detail refreshes compatibility without losing a review draft", async () => {
  const child = <DishBrowserScreen restaurantId="r1" isAuthenticated authToken={token} />;
  const { rerender } = render(withQuestionnaireRevision(child, 1));
  expect(await screen.findByText("Above Preference")).toBeOnTheScreen();
  fireEvent.press(screen.getByText("Chili noodles"));
  await screen.findByText("Median Spiciness");
  fireEvent.changeText(screen.getByLabelText("Review comment"), "Draft about my lunch");

  signedInCompatibility = "Within Preference";
  rerender(withQuestionnaireRevision(child, 2));

  expect(screen.queryByDisplayValue("Draft about my lunch")).toBeOnTheScreen();
  expect(await screen.findByText("Within Preference")).toBeOnTheScreen();
  expect(screen.getByDisplayValue("Draft about my lunch")).toBeOnTheScreen();
});

test("a failed questionnaire refresh keeps the open dish and review draft", async () => {
  const child = <DishBrowserScreen restaurantId="r1" initialDishId="d1" isAuthenticated authToken={token} />;
  const { rerender } = render(withQuestionnaireRevision(child, 1));
  await screen.findByText("Above Preference");
  fireEvent.changeText(screen.getByLabelText("Review comment"), "Draft about my lunch");

  global.fetch.mockRejectedValueOnce(new Error("Network unavailable"));
  await act(async () => rerender(withQuestionnaireRevision(child, 2)));

  expect(screen.queryByText("Above Preference")).toBeOnTheScreen();
  expect(screen.getByDisplayValue("Draft about my lunch")).toBeOnTheScreen();
});

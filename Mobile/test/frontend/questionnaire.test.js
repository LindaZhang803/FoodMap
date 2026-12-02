import React from "react";
import { Alert } from "react-native";
import * as SecureStore from "expo-secure-store";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import AccountApp from "../../AccountApp";
import useAuthSession from "../../src/modules/accounts/hooks/useAuthSession";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => "alice-token"),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("../../src/config/api", () => ({ API_ORIGIN: "http://foodmap.test" }));
jest.mock("../../src/modules/accounts/screens/ReviewHistorySection", () => () => null);

const path = "/api/users/me/spiciness-questionnaire";
const url = "http://foodmap.test" + path;
const user = { id: "alice", username: "Alice", email: "alice@example.test" };
const originalFetch = global.fetch;
let stored;
let requestQuestionnaire;
let alert;

function json(body, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

function envelope(answers, revision) {
  return {
    questionnaire: answers && {
      version: 1,
      answers,
      savedAt: `2026-12-01T12:00:0${revision}.000Z`,
    },
    supportedVersion: 1,
    questionnaireCompleted: Boolean(answers),
    spicinessQuestionnaireRevision: revision,
  };
}

function Account({ onUserChange, onSignInRequired }) {
  const session = useAuthSession();
  return <AccountApp session={session} onUserChange={onUserChange} onSignInRequired={onSignInRequired} />;
}

beforeEach(() => {
  alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  SecureStore.deleteItemAsync.mockClear();
  stored = envelope(null, 0);
  requestQuestionnaire = jest.fn(async (options) => {
    if (options.method === "PUT") {
      stored = envelope(JSON.parse(options.body).answers, stored.spicinessQuestionnaireRevision + 1);
    }
    return json(stored);
  });
  global.fetch = jest.fn(async (requestUrl, options) => {
    switch (new URL(requestUrl).pathname) {
      case "/api/users/me":
        return json({ user });
      case path:
        return requestQuestionnaire(options);
      default:
        throw new Error(`Unexpected request: ${requestUrl}`);
    }
  });
});

afterEach(() => {
  alert.mockRestore();
  global.fetch = originalFetch;
});

async function openQuestionnaire() {
  fireEvent.press(await screen.findByRole("button", { name: "Edit Spiciness Preferences" }, { timeout: 4000 }));
}

function chooseAnswers() {
  fireEvent.press(screen.getAllByRole("radio", { name: "Mild" })[0]);
  fireEvent.press(screen.getByRole("radio", { name: "Sometimes" }));
  fireEvent.press(screen.getAllByRole("radio", { name: "Hot" })[1]);
}

function saveButton() {
  return screen.getByRole("button", { name: "Save Preferences" });
}

test("saves the authenticated version-one answers, reloads them, and updates the revision on edit", async () => {
  const onUserChange = jest.fn();
  render(<Account onUserChange={onUserChange} />);
  await openQuestionnaire();

  await screen.findByRole("button", { name: "Save Preferences" });
  expect(global.fetch).toHaveBeenCalledWith(url, expect.objectContaining({
    method: "GET",
    headers: expect.objectContaining({ Authorization: "Bearer alice-token" }),
  }));
  fireEvent.press(saveButton());
  expect(screen.getByRole("alert")).toHaveTextContent("Please select your preferred spiciness level.");
  expect(requestQuestionnaire).toHaveBeenCalledTimes(1);

  chooseAnswers();
  fireEvent.press(saveButton());
  await waitFor(() => expect(alert).toHaveBeenCalledWith("Preferences saved"));
  expect(global.fetch).toHaveBeenCalledWith(url, expect.objectContaining({
    method: "PUT",
    headers: expect.objectContaining({ Authorization: "Bearer alice-token" }),
    body: JSON.stringify({
      version: 1,
      answers: { preferredSpiciness: 2, spicyFoodFrequency: "sometimes", maximumSpiciness: 4 },
    }),
  }));
  expect(onUserChange).toHaveBeenLastCalledWith(expect.objectContaining({
    questionnaireCompleted: true,
    spicinessQuestionnaireRevision: 1,
  }));
  expect(screen.getByText(`Last saved ${new Date(stored.questionnaire.savedAt).toLocaleString()}`)).toBeOnTheScreen();
  const firstSavedAt = stored.questionnaire.savedAt;

  fireEvent.press(screen.getByRole("button", { name: "Back to profile" }));
  await openQuestionnaire();
  expect(await screen.findByRole("radio", { name: "Sometimes", checked: true })).toBeOnTheScreen();
  expect(screen.getByRole("radio", { name: "Mild", checked: true })).toBeOnTheScreen();
  expect(screen.getByRole("radio", { name: "Hot", checked: true })).toBeOnTheScreen();
  expect(requestQuestionnaire.mock.calls.map(([options]) => options.method)).toEqual(["GET", "PUT", "GET"]);

  fireEvent.press(screen.getByRole("radio", { name: "Often" }));
  fireEvent.press(saveButton());
  await waitFor(() => expect(onUserChange).toHaveBeenLastCalledWith(expect.objectContaining({
    spicinessQuestionnaireRevision: 2,
  })));
  expect(stored.questionnaire.savedAt).not.toBe(firstSavedAt);
  expect(screen.getByText(`Last saved ${new Date(stored.questionnaire.savedAt).toLocaleString()}`)).toBeOnTheScreen();
});

test("blocks editing until a failed read is retried and prevents duplicate saves", async () => {
  requestQuestionnaire.mockResolvedValueOnce(json({ message: "Internal server error" }, 503));
  render(<Account />);
  await openQuestionnaire();

  expect(screen.queryByRole("button", { name: "Save Preferences" })).toBeNull();
  fireEvent.press(await screen.findByRole("button", { name: "Try Again" }));
  await screen.findByRole("button", { name: "Save Preferences" });
  chooseAnswers();
  let completeSave;
  requestQuestionnaire.mockImplementationOnce(() => new Promise((resolve) => { completeSave = resolve; }));

  fireEvent.press(saveButton());
  expect(saveButton()).toBeDisabled();
  fireEvent.press(saveButton());
  expect(requestQuestionnaire.mock.calls.map(([options]) => options.method)).toEqual(["GET", "GET", "PUT"]);
  await act(async () => completeSave(json(envelope({
    preferredSpiciness: 2, spicyFoodFrequency: "sometimes", maximumSpiciness: 4,
  }, 1))));
  expect(saveButton()).toBeEnabled();
});

test("shows a field validation message, then allows retrying a connection failure", async () => {
  render(<Account />);
  await openQuestionnaire();
  await screen.findByRole("button", { name: "Save Preferences" });
  chooseAnswers();

  requestQuestionnaire.mockResolvedValueOnce(json({
    field: "answers.maximumSpiciness",
    message: "Choose an integer from 1 to 5.",
  }, 400));
  fireEvent.press(saveButton());
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(
    "Maximum Preferred Spiciness: Choose an integer from 1 to 5."
  ));

  requestQuestionnaire.mockRejectedValueOnce(new TypeError("Network request failed"));
  fireEvent.press(saveButton());
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(
    "Could not connect to the server. Please try again."
  ));
  expect(screen.getByRole("radio", { name: "Hot", checked: true })).toBeOnTheScreen();

  fireEvent.press(saveButton());
  await waitFor(() => expect(alert).toHaveBeenCalledWith("Preferences saved"));
});

test.each(["GET", "PUT"])("takes the user to sign-in after a questionnaire %s returns 401", async (method) => {
  const onSignInRequired = jest.fn();
  if (method === "GET") {
    requestQuestionnaire.mockResolvedValueOnce(json({ message: "Invalid token" }, 401));
  }
  render(<Account onSignInRequired={onSignInRequired} />);
  await openQuestionnaire();

  if (method === "PUT") {
    await screen.findByRole("button", { name: "Save Preferences" });
    chooseAnswers();
    requestQuestionnaire.mockResolvedValueOnce(json({ message: "Invalid token" }, 401));
    fireEvent.press(saveButton());
  }

  await waitFor(() => expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("foodmap.auth.token"));
  expect(alert).toHaveBeenCalledWith("Sign-in required", "Your session expired. Please sign in again.");
  expect(onSignInRequired).toHaveBeenCalledWith("profile");
  expect(await screen.findByRole("button", { name: "Log In" })).toBeOnTheScreen();
  expect(global.fetch.mock.calls.some(([requestUrl]) => new URL(requestUrl).pathname === "/api/auth/logout")).toBe(false);
});

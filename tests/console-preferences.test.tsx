// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConsolePreferences, PreferenceControls } from "@/components/console/ConsolePreferences";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.cookie = "axv_locale=; Max-Age=0; Path=/";
  document.cookie = "axv_console_theme=; Max-Age=0; Path=/";
});

it("defaults to dark mode and restores selected light/dark theme and flag-based language", () => {
  const controls = <ConsolePreferences><PreferenceControls /></ConsolePreferences>;
  const page = render(controls);
  expect(page.container.firstElementChild?.getAttribute("data-theme")).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Aktifkan mode terang" }));
  expect(page.container.firstElementChild?.getAttribute("data-theme")).toBe("light");
  const langBtn = screen.getByRole("button", { name: /^Bahasa:/ });
  expect(langBtn.querySelector("img")?.getAttribute("src")).toBe("/flags/id.svg");
  fireEvent.click(langBtn);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "English (UK)" }));
  expect(page.container.firstElementChild?.getAttribute("lang")).toBe("en");
  expect(screen.getByRole("button", { name: "Language: English (UK)" }).querySelector("img")?.getAttribute("src")).toBe("/flags/gb.svg");
  page.unmount();

  const nextPage = render(controls);
  expect(nextPage.container.firstElementChild?.getAttribute("lang")).toBe("en");
  expect(nextPage.container.firstElementChild?.getAttribute("data-theme")).toBe("light");
  fireEvent.click(screen.getByRole("button", { name: "Switch to dark mode" }));
  expect(nextPage.container.firstElementChild?.getAttribute("data-theme")).toBe("dark");
});

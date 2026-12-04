// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConsolePreferences, PreferenceControls } from "@/components/console/ConsolePreferences";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.cookie = "axv_locale=; Max-Age=0; Path=/";
});

it("restores the selected theme and flag-based language on returning to the console", () => {
  const controls = <ConsolePreferences><PreferenceControls /></ConsolePreferences>;
  const page = render(controls);
  fireEvent.click(screen.getByRole("button", { name: "Aktifkan mode gelap" }));
  const langBtn = screen.getByRole("button", { name: /^Bahasa:/ });
  expect(langBtn.querySelector("img")?.getAttribute("src")).toBe("/flags/id.svg");
  fireEvent.click(langBtn);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "English (UK)" }));
  expect(page.container.firstElementChild?.getAttribute("lang")).toBe("en");
  expect(screen.getByRole("button", { name: "Language: English (UK)" }).querySelector("img")?.getAttribute("src")).toBe("/flags/gb.svg");
  page.unmount();

  const nextPage = render(controls);
  expect(nextPage.container.firstElementChild?.getAttribute("lang")).toBe("en");
  expect(nextPage.container.firstElementChild?.getAttribute("data-theme")).toBe("dark");
  fireEvent.click(screen.getByRole("button", { name: "Switch to light mode" }));
  expect(nextPage.container.firstElementChild?.getAttribute("data-theme")).toBe("light");
});

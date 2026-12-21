import { trUi } from "./i18n";

export function setupHeaderClock(stage: HTMLElement) {
  const normalNav = stage.querySelector<HTMLElement>(".music-header .music-topnav")!;
  const clock = document.createElement("time"); clock.className = "foobar-clock";
  clock.setAttribute("aria-label", trUi("当前日期和时间"));
  const settingsButton = normalNav.querySelector<HTMLButtonElement>('[data-action="settings"]')!;
  normalNav.insertBefore(clock, settingsButton);
  const tickClock = () => {
    const now = new Date();
    clock.dateTime = now.toISOString();
    clock.innerHTML = `<strong>${now.toLocaleTimeString("en-GB")}</strong><small>${now.toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric" }).toUpperCase()}</small>`;
  };
  tickClock();
  setInterval(tickClock, 1000);
}

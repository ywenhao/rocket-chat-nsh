import { managed, readPreference, savePreference } from "./preferences";
import { colorScheme, setColorScheme, signal } from "nsh";
import type { Presence } from "./protocol";

export const modes = ["system", "light", "dark"] as const;
type Appearance = (typeof modes)[number];

const light = {
  paper: "#ffffff",
  title: "#e8ebef",
  panel: "#f5f7fa",
  composer: "#f0f2f5",
  border: "#dde2e9",
  line: "#c4cad5",
  ink: "#222935",
  text: "#394253",
  muted: "#697485",
  accent: "#d01b49",
  solid: "#d91c4e",
  tint: "#ffeaf0",
  hover: "#eef1f6",
  info: "#e0f1ff",
  infoText: "#1d5b87",
  link: "#115ad1",
  code: "#f0f2f5",
  codeText: "#24292f",
  bar: "#303642",
  rail: "#343b47",
  railActive: "#4e5869",
  railHover: "#424b5b",
  railText: "#d8dee9",
  railMuted: "#acb6c6",
  field: "#252a33",
  divider: "#48505f",
  mentionAllBg: "#fef3c7",
  mentionAllText: "#92400e",
  roleBg: "#e4e7ea",
};
const dark: typeof light = {
  paper: "#191e28",
  title: "#10141c",
  panel: "#212733",
  composer: "#282f3e",
  border: "#333c4d",
  line: "#475167",
  ink: "#f5f7fc",
  text: "#dbe1ec",
  muted: "#acb7cc",
  accent: "#ff829e",
  solid: "#d82151",
  tint: "#492436",
  hover: "#2b3444",
  info: "#1b374a",
  infoText: "#9bd7ff",
  link: "#739ede",
  code: "#282f3e",
  codeText: "#e6edf3",
  bar: "#141922",
  rail: "#141922",
  railActive: "#363f54",
  railHover: "#252d3b",
  railText: "#d2d9e6",
  railMuted: "#98a7c0",
  field: "#202635",
  divider: "#323b4b",
  mentionAllBg: "#4a3619",
  mentionAllText: "#f6c967",
  roleBg: "#2e3545",
};
export const palette = () => (colorScheme() === "dark" ? dark : light);

// Rocket.Chat's status colors for light content and dark surfaces.
const lightPresence = { online: "#148660", away: "#ac892f", busy: "#d40c26", offline: "#6c737a" };
const darkPresence = { online: "#22be88", away: "#b08c30", busy: "#c75765", offline: "#8b9098" };

export function presenceColor(status: Presence, onDarkSurface = false) {
  return (onDarkSurface || colorScheme() === "dark" ? darkPresence : lightPresence)[status];
}

export function linkStyle() {
  const color = palette().link;
  return { color, textDecorationLine: "underline" as const, textDecorationColor: color };
}

export function useAppearance() {
  const preference = signal<Appearance>("system");
  let selected = false;
  function apply(mode: Appearance) {
    preference.set(mode);
    setColorScheme(mode);
  }
  const ready = readPreference("appearance")
    .then((value) => {
      if (!selected && (value === "light" || value === "dark" || value === "system")) apply(value);
    })
    .catch(() => {});
  return {
    preference,
    ready,
    select(mode: Appearance) {
      if (managed("appearance")) return;
      selected = true;
      apply(mode);
      savePreference("appearance", mode);
    },
  };
}
export type Theme = ReturnType<typeof useAppearance>;

import {
  Canvas,
  cleanup,
  effect,
  signal,
  Image,
  locale,
  Path2D,
  Text,
  View,
  type CanvasRenderingContext2D,
} from "nsh";
import { managed } from "./preferences";
import { Tooltip } from "nsh/base";
import { currentWindow, isAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { languages, type Language } from "./language";
import { colorTransition, pressTransition, Spinner, transformTransition } from "./motion";
import type { Presence } from "./protocol";
import { modes, palette as c, presenceColors, type Theme } from "./theme";

const paths = {
  system: "M4 4H20Q22 4 22 6V16H2V6Q2 4 4 4ZM12 16V20M8 20H16",
  light:
    "M16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12ZM12 2V4M12 20V22M22 12H20M4 12H2M5 5L6.5 6.5M19 19L17.5 17.5M5 19L6.5 17.5M19 5L17.5 6.5",
  dark: "M20.7 15A9 9 0 1 1 9 3.3A9 9 0 0 0 20.7 15Z",
  plus: "M12 4V20M4 12H20",
  minimize: "M3 12H21",
  maximize: "M4 4H20V20H4Z",
  restore: "M4 8H16V20H4ZM8 8V4H20V16H16",
  resetZoom: "M3 21L10 14M4 14H10V20M21 3L14 10M20 10H14V4",
  windowClose: "M4 4L20 20M20 4L4 20",
  close: "M6 6L18 18M18 6L6 18",
  left: "M15 5L8 12L15 19",
  right: "M9 5L16 12L9 19",
  down: "M5 9L12 16L19 9",
  up: "M5 15L12 8L19 15",
  translate: "M4 5H14M9 3V5M6 5Q7 11 13 14M12 5Q10 11 5 14M13 19L17 10L21 19M14.5 16H19.5",
  menu: "M3 6H21M3 12H21M3 18H21",
  more: "M5 11A1 1 0 1 1 5 13A1 1 0 1 1 5 11M12 11A1 1 0 1 1 12 13A1 1 0 1 1 12 11M19 11A1 1 0 1 1 19 13A1 1 0 1 1 19 11",
  moreVertical:
    "M12 5A1 1 0 1 1 12 7A1 1 0 1 1 12 5M12 11A1 1 0 1 1 12 13A1 1 0 1 1 12 11M12 17A1 1 0 1 1 12 19A1 1 0 1 1 12 17",
  bell: "M18 8A6 6 0 0 0 6 8C6 15 3 17 3 17H21C21 17 18 15 18 8ZM10 21A2 2 0 0 0 14 21",
  bellOff:
    "M13.7 21A2 2 0 0 1 10.3 21M18 8A6 6 0 0 0 9.3 2.7M6.3 6.3A6 6 0 0 0 6 8C6 15 3 17 3 17H17M2 2L22 22",
  eyeOff:
    "M3 3L21 21M10.6 10.6A2 2 0 0 0 13.4 13.4M9.4 5.3Q17 3 22 12Q20.3 14.7 18.4 16.2M14.6 18.7Q7 21 2 12Q3.7 9.3 5.6 7.8",
  arrowUp: "M12 19V5M6 11L12 5L18 11",
  arrowDown: "M12 5V19M6 13L12 19L18 13",
  archive: "M3 4H21V8H3ZM5 8V19Q5 20 6 20H18Q19 20 19 19V8M10 12H14",
  externalLink: "M14 4H20V10M20 4L10 14M18 13V19Q18 20 17 20H5Q4 20 4 19V7Q4 6 5 6H11",
  flag: "M5 3V21M5 4H18L15 9L18 14H5",
  replyDm: "M9 10L4 15L9 20M20 4V11Q20 15 16 15H4",
  report: "M12 3L22 20H2ZM12 9V13M12 16.5V17",
  discussion:
    "M4 4H15Q17 4 17 6V11Q17 13 15 13H9L5 16V13H4Q2 13 2 11V6Q2 4 4 4ZM19 9H20Q22 9 22 11V16Q22 18 20 18H19V21L15 18H11Q9 18 9 16",
  smilePlus: "M21 12A9 9 0 1 1 12 3M8 14Q12 18 16 14M9 9V10M15 9V10M18 3V9M15 6H21",
  microphone:
    "M9 5A3 3 0 0 1 15 5V12A3 3 0 0 1 9 12ZM5 10V12A7 7 0 0 0 19 12V10M12 19V22M9 22H15",
  monitor: "M3 4H21V17H3ZM12 17V21M8 21H16",
  video: "M3 7Q3 5 5 5H14Q16 5 16 7V17Q16 19 14 19H5Q3 19 3 17ZM16 10L21 7V17L16 14Z",
  at: "M16 12A4 4 0 1 1 12 8A4 4 0 0 1 16 12V13.5A2.5 2.5 0 0 0 21 13.5V12A9 9 0 1 0 15.5 20.3",
  eraser: "M7 20H21M5 14L14 5Q15.5 3.5 17 5L20 8Q21.5 9.5 20 11L11 20H7L4 17Q2.5 15.5 4 14Z",
  home: "M3 10.5L12 3L21 10.5V20Q21 21 20 21H15V14H9V21H4Q3 21 3 20Z",
  directory:
    "M6 4H19Q20 4 20 5V19Q20 20 19 20H6Q5 20 5 19V5Q5 4 6 4ZM3 8H5M3 12H5M3 16H5M11.5 8.5L10.5 15.5M14.5 8.5L13.5 15.5M9 10.5H16M8.5 13.5H15.5",
  sort: "M3 6H13M3 12H11M3 18H9M17 5V19M13 15L17 19L21 15",
  mail: "M4 4H20Q22 4 22 6V18Q22 20 20 20H4Q2 20 2 18V6Q2 4 4 4ZM3 6L12 13L21 6",
  check: "M5 12L10 17L20 6",
  calendar: "M5 5H19Q21 5 21 7V19Q21 21 19 21H5Q3 21 3 19V7Q3 5 5 5ZM7 3V7M17 3V7M3 10H21",
  clock: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12ZM12 6V12L16 15",
  shield: "M12 2L21 6V11C21 16 17 20 12 22C7 20 3 16 3 11V6Z",
  leaf: "M4 18C0 8 12 2 21 3C21 13 16 23 5 20M3 22L16 9",
  burger:
    "M3 9C4 1 20 1 21 9ZM3 12H21M3 15Q5 13 7 15T11 15T15 15T19 15H21M3 18H21Q21 21 18 21H6Q3 21 3 18Z",
  ball: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12ZM12 7L17 10L15 15H9L7 10ZM12 2V7M2.6 9L7 10M17 10L21.4 9M9 15L6 20M15 15L18 20",
  airplane:
    "M10 10V5Q10 2 12 2Q14 2 14 5V10L21 15V17L14 15V19L17 21V22L12 21L7 22V21L10 19V15L3 17V15Z",
  bulb: "M8 18V16C8 14 5 13 5 9A7 7 0 1 1 19 9C19 13 16 14 16 16V18ZM9 21H15M12 18V11",
  percent:
    "M4 20L20 4M9 6.5A2.5 2.5 0 1 1 4 6.5A2.5 2.5 0 1 1 9 6.5M20 17.5A2.5 2.5 0 1 1 15 17.5A2.5 2.5 0 1 1 20 17.5",
  rocket:
    "M9 15L8 11Q13 3 21 3Q21 11 13 16ZM8 11L5 11L2 15L9 15M13 16L13 19L9 22L9 15M7 18L3 22M17 8A1 1 0 1 1 15 8A1 1 0 1 1 17 8",
  download: "M12 3V15M7 10L12 15L17 10M4 15V20H20V15",
  downloadCheck: "M10.5 2.5V13M6 8.5L10.5 13L15 8.5M3 14V19H9.8",
  cloudDownload:
    "M7 17H6A4.5 4.5 0 0 1 5.5 8A6.5 6.5 0 0 1 18 8.2A4.4 4.4 0 0 1 18.1 17H17M12 11V21M8.5 17.5L12 21L15.5 17.5",
  refresh: "M21 5V11H15M20.5 10A8.5 8.5 0 1 0 20 16",
  hash: "M10 3L6 21M18 3L14 21M4 8H21M3 16H20",
  hashLock: "M9.5 4L6 20M15.3 13.8L14 20M4 8.5H12M3 16H19.5M16 6V4.3A2 2 0 0 1 20 4.3V6",
  lock: "M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10M12 14V17",
  team: "M15 8A4 4 0 1 1 7 8A4 4 0 1 1 15 8ZM3 20V18Q3 14 11 14Q19 14 19 18V20M18 5Q23 8 18 11M20 14Q23 15 23 19",
  teamLock:
    "M6.9 9.5A2.1 2.1 0 1 1 2.7 9.5A2.1 2.1 0 1 1 6.9 9.5ZM1.8 17.8V16.6Q1.8 14.2 5.2 14.2M12.8 13.5A2.6 2.6 0 1 1 7.6 13.5A2.6 2.6 0 1 1 12.8 13.5ZM5 21.2V20Q5 17.5 10.2 17.5Q15.4 17.5 15.4 20V21.2M16 6V4.3A2 2 0 0 1 20 4.3V6",
  user: "M16 8A4 4 0 1 1 8 8A4 4 0 1 1 16 8ZM4 21V19Q4 14 12 14Q20 14 20 19V21",
  preferences:
    "M2 6H6M10 6H22M2 12H14M18 12H22M2 18H6M10 18H22M10 6A2 2 0 1 1 6 6A2 2 0 1 1 10 6M18 12A2 2 0 1 1 14 12A2 2 0 1 1 18 12M10 18A2 2 0 1 1 6 18A2 2 0 1 1 10 18",
  star: "M12 2L15.1 8.5L22 9.5L17 14.4L18.2 21.5L12 18.2L5.8 21.5L7 14.4L2 9.5L8.9 8.5Z",
  search: "M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5ZM16 16L21 21",
  info: "M21.5 12A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 1 1 21.5 12ZM12 11V17M12 7V7.6",
  send: "M22 2L15 22L10 14L2 9ZM10 14L22 2",
  quote: "M4 5H10V12Q10 17 5 19M4 5V12H10M14 5H20V12Q20 17 15 19M14 5V12H20",
  smile: "M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12ZM8 14Q12 19 16 14M8 9V10M16 9V10",
  code: "M7 7L2 12L7 17M17 7L22 12L17 17M14 4L10 20",
  bold: "M7 4H13A4 4 0 0 1 13 12H7ZM7 12H14A4 4 0 0 1 14 20H7Z",
  italic: "M10 4H19M5 20H14M14.5 4L9.5 20",
  strike: "M17 7C17 3 7 2 7 7Q7 9 10 10M3 12H21M8 17C9 21 18 21 17 16Q17 14 14 13",
  codeBlock:
    "M5 4H19Q21 4 21 6V18Q21 20 19 20H5Q3 20 3 18V6Q3 4 5 4ZM9 9L6 12L9 15M15 9L18 12L15 15M13 8L11 16",
  ordered: "M9 6H21M9 12H21M9 18H21M3 5L4 4V9M3 9H5M2 15Q2 13 4 13Q7 13 5 16L2 19H6",
  link: "M10 13A5 5 0 0 0 17 13L20 10A5 5 0 0 0 13 3L11 5M14 11A5 5 0 0 0 7 11L4 14A5 5 0 0 0 11 21L13 19",
  list: "M8 6H21M8 12H21M8 18H21M3 6H4M3 12H4M3 18H4",
  copy: "M8 8H20V21H8ZM4 16V3H15",
  clip: "M20 11L11 20A5.7 5.7 0 0 1 3 12L13 2A4 4 0 0 1 19 8L9 18A2.1 2.1 0 0 1 6 15L15 6",
  image:
    "M5 3H19Q21 3 21 5V19Q21 21 19 21H5Q3 21 3 19V5Q3 3 5 3ZM3 17L9 11L14 16L17 13L21 17M17 8A2 2 0 1 1 13 8A2 2 0 1 1 17 8Z",
  spinner: "M21 12A9 9 0 1 1 12 3",
  edit: "M4 16L16 4Q18 2 20 4Q22 6 20 8L8 20L3 21ZM14 6L18 10",
  trash: "M3 6H21M9 6V3H15V6M6 6L7 21H17L18 6M10 10V17M14 10V17",
  logout: "M10 4H4V20H10M9 12H22M17 7L22 12L17 17",
  thread:
    "M4 5H17Q19 5 19 7V13Q19 15 17 15H10L6 18V15H4Q2 15 2 13V7Q2 5 4 5ZM11 19H20Q22 19 22 17V11",
  pin: "M9 4H15L14 10L18 13V15H6V13L10 10ZM12 15V21",
  forward: "M15 5L21 11L15 17M21 11H9Q4 11 4 16V19",
  users:
    "M15 8A4 4 0 1 1 7 8A4 4 0 1 1 15 8ZM3 20V18Q3 14 11 14Q19 14 19 18V20M17 5A3 3 0 0 1 17 11M20 14Q23 15 23 19",
  chat: "M4 16C-1 10 4 3 12 3C18 3 22 7 22 12C22 18 15 21 8 19L3 21ZM8 11V12M12 11V12M16 11V12",
};

export type Glyph = keyof typeof paths;

const cornerLockBody =
  "M14.5 6H21.5Q22.5 6 22.5 7V10.5Q22.5 11.5 21.5 11.5H14.5Q13.5 11.5 13.5 10.5V7Q13.5 6 14.5 6Z";

// Filled bottom-right circle with a transparent cutout checkmark via even-odd fill.
const cornerCheckBadge =
  "M22.4 16.8A5.3 5.3 0 1 1 11.8 16.8A5.3 5.3 0 1 1 22.4 16.8Z" +
  "M15.3 16.3L16.45 17.45L19.1 14.8A0.78 0.78 0 0 1 20.2 15.9" +
  "L17 19.1A0.78 0.78 0 0 1 15.9 19.1" +
  "L14.2 17.4A0.78 0.78 0 0 1 15.3 16.3Z";

const filledOverlays: Partial<Record<Glyph, string>> = {
  hashLock: cornerLockBody,
  teamLock: cornerLockBody,
  downloadCheck: cornerCheckBadge,
};

const iconPathCache: Partial<Record<Glyph, Path2D>> = {};
const overlayPathCache: Partial<Record<string, Path2D>> = {};

function getIconPath(name: Glyph) {
  return (iconPathCache[name] ??= new Path2D(paths[name]));
}

function getOverlayPath(name: Glyph) {
  const pathData = filledOverlays[name];

  if (!pathData) {
    return undefined;
  }

  return (overlayPathCache[pathData] ??= new Path2D(pathData));
}

export function drawIcon(
  ctx: CanvasRenderingContext2D,
  name: Glyph,
  width: number,
  height: number,
  color?: string,
  fill?: boolean,
) {
  ctx.scale(width / 24, height / 24);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = name === "bold" ? 3 : name === "teamLock" || name === "hashLock" ? 1.65 : 1.8;
  ctx.strokeStyle = ctx.fillStyle = color ?? c().text;

  const path = getIconPath(name);

  if (fill) {
    ctx.fill(path);
  }

  ctx.stroke(path);

  const overlay = getOverlayPath(name);

  if (overlay) {
    ctx.fill(overlay, "evenodd");
  }
}

export function Icon(p: { name: Glyph; color?: string; size?: number; fill?: boolean }) {
  return (
    <Canvas
      style={{ width: p.size ?? 18, height: p.size ?? 18, flexShrink: 0 }}
      draw={(ctx, size) => drawIcon(ctx, p.name, size.width, size.height, p.color, p.fill)}
    />
  );
}

// Draw on a 12 × 12 grid. The clock, minus and hollow center are transparent.
const presenceCircle = "M12 6A6 6 0 1 1 0 6A6 6 0 1 1 12 6Z";
const presencePaths: Record<Presence, string> = {
  online: presenceCircle,
  away: presenceCircle + "M5.2 3a.8.8 0 0 1 1.6 0v2.62l2.1 1.68a.8.8 0 1 1 -1 1.25L5.2 6.38Z",
  busy: presenceCircle + "M4 5.15h4a.85.85 0 0 1 0 1.7H4a.85.85 0 0 1 0-1.7Z",
  offline: presenceCircle + "M10 6A4 4 0 1 1 2 6A4 4 0 1 1 10 6Z",
};
const presencePathCache: Partial<Record<Presence, Path2D>> = {};

export function drawPresence(ctx: CanvasRenderingContext2D, status: Presence, size: number) {
  ctx.scale(size / 12, size / 12);
  ctx.fillStyle = presenceColors[status];
  ctx.fill((presencePathCache[status] ??= new Path2D(presencePaths[status])), "evenodd");
}

export function PresenceDot(p: { status: Presence; size?: number; label?: string }) {
  return (
    <View
      tooltip={p.label ? <Tip text={p.label} placement="top" /> : undefined}
      style={{ alignItems: "center", justifyContent: "center", flexShrink: 0 }}
    >
      <Canvas
        testID={"presence-dot-" + p.status}
        style={{ width: p.size ?? 12, height: p.size ?? 12, flexShrink: 0 }}
        draw={(ctx, size) => drawPresence(ctx, p.status, size.width)}
      />
    </View>
  );
}

let closeActiveTip: (() => void) | undefined;
const activeTipFlag = signal(false);
let mainTipsSuppressed = false;
const mainPopups = new Set<() => void>();

export function hasActiveTip() {
  return activeTipFlag();
}

export function useMainPopup(active: () => boolean, close: () => void) {
  const win = isAvailable ? currentWindow() : null;

  if (win && !win.main) {
    return;
  }

  effect(() => {
    if (!active()) {
      return;
    }

    mainPopups.add(close);

    return () => {
      mainPopups.delete(close);
    };
  });
}

export function dismissTip(): boolean {
  if (!closeActiveTip) {
    return false;
  }

  const close = closeActiveTip;
  closeActiveTip = undefined;
  activeTipFlag.set(false);
  close();
  return true;
}

export function dismissMainPopups(): boolean {
  let closed = dismissTip();

  if (mainPopups.size > 0) {
    closed = true;
    for (const close of Array.from(mainPopups)) {
      close();
    }
  }

  return closed;
}

export function setMainTipsSuppressed(suppressed: boolean): boolean {
  mainTipsSuppressed = suppressed;
  return suppressed ? dismissMainPopups() : false;
}

const tipStartingStyle = { opacity: 0, translate: [0, 2] as [number, number] };
const tipTextStyle = {
  color: "#ffffff",
  fontSize: 12,
  lineHeight: 17,
  fontWeight: 500,
} as const;
const tipBaseStyle = {
  backgroundColor: "#1f2329",
  borderRadius: 6,
  borderWidth: 1,
  borderColor: "rgba(255, 255, 255, 0.14)",
  paddingHorizontal: 9,
  paddingVertical: 5,
  boxShadow: "0 4px 12px #00000033",
} as const;

export function Tip(p: {
  text: string;
  placement?: "top" | "bottom" | "left" | "right";
  delay?: number;
  maxWidth?: number;
  onOpen?: () => void;
}) {
  const shown = signal(false);
  const win = isAvailable ? currentWindow() : null;

  function close() {
    if (closeActiveTip === close) {
      closeActiveTip = undefined;
      activeTipFlag.set(false);
    }

    shown.set(false);
  }

  cleanup(() => {
    if (closeActiveTip === close) {
      closeActiveTip = undefined;
      activeTipFlag.set(false);
    }
  });

  return (
    <Tooltip
      open={shown()}
      onOpenChange={({ open }) => {
        if (!open) {
          close();
          return;
        }

        const state = win?.state();

        if ((win?.main && mainTipsSuppressed) || state?.visible === false || state?.minimized) {
          close();
          return;
        }

        if (closeActiveTip !== close) {
          dismissTip();
        }

        closeActiveTip = close;
        activeTipFlag.set(true);
        shown.set(true);
      }}
      placement={p.placement ?? "top"}
      delay={p.delay ?? 250}
      offset={6}
      onOpen={p.onOpen}
      style={{
        ...tipBaseStyle,
        maxWidth: p.maxWidth ?? 260,
        ...transformTransition(110),
      }}
      startingStyle={tipStartingStyle}
    >
      <Text style={tipTextStyle}>{p.text}</Text>
    </Tooltip>
  );
}

export function Tool(p: {
  label: string;
  icon: Glyph;
  action: () => void;
  id?: string;
  color?: string;
  size?: number;
  buttonSize?: number;
  active?: boolean;
  disabled?: boolean;
  rail?: boolean;
  filled?: boolean;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={p.active === undefined ? undefined : { pressed: p.active }}
      focusVisibleStyle={{
        outlineWidth: 2,
        outlineColor: p.rail ? "#fff" : c().accent,
        outlineOffset: -2,
      }}
      tooltip={<Tip text={p.label} placement={p.tooltipPlacement} />}
      disabled={p.disabled}
      onPress={() => p.action()}
      style={{
        width: p.buttonSize ?? 32,
        height: p.buttonSize ?? 32,
        flexShrink: 0,
        borderRadius: 7,
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        backgroundColor: p.active ? (p.rail ? c().railActive : c().tint) : "transparent",
        ...pressTransition(),
      }}
      hoverStyle={{ backgroundColor: p.rail ? c().railHover : c().hover }}
      activeStyle={{ opacity: 0.78, scale: 0.94 }}
      disabledStyle={{ opacity: 0.35 }}
    >
      <Icon
        name={p.icon}
        size={p.size}
        fill={p.filled}
        color={p.color ?? (p.rail ? c().railText : p.active ? c().accent : c().text)}
      />
    </View>
  );
}

export function ThemeSwitch(p: { theme: Theme; rail?: boolean; idPrefix?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 2,
        borderRadius: 9,
        backgroundColor: p.rail ? c().field : c().title,
      }}
    >
      <Each of={modes}>
        {(mode) => (
          <Tool
            id={(p.idPrefix ?? "theme") + "-" + mode()}
            icon={mode()}
            label={t(`theme.${mode()}`)}
            size={16}
            active={p.theme.preference() === mode()}
            rail={p.rail}
            color={p.theme.preference() === mode() && p.rail ? "#fff" : undefined}
            disabled={managed("appearance")}
            action={() => p.theme.select(mode())}
          />
        )}
      </Each>
    </View>
  );
}

export function LanguageSwitch(p: { select: (language: Language) => void; rail?: boolean }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        padding: 2,
        gap: 2,
        borderRadius: 9,
        backgroundColor: p.rail ? c().field : c().title,
      }}
    >
      <Each of={languages}>
        {(language) => {
          const active = () => locale() === language();
          const name = () =>
            language() === "en" ? t("language.english") : t("language.chinese");
          return (
            <View
              role="button"
              testID={"language-" + language()}
              disabled={managed("language")}
              disabledStyle={{ opacity: 0.6 }}
              accessibilityLabel={t("language.choose", { name: name() })}
              accessibilityState={{ selected: active() }}
              focusVisibleStyle={{
                outlineWidth: 2,
                outlineColor: p.rail ? "#fff" : c().accent,
                outlineOffset: -2,
              }}
              onPress={() => p.select(language())}
              style={{
                height: 31,
                paddingHorizontal: 10,
                justifyContent: "center",
                cursor: "pointer",
                borderRadius: 7,
                backgroundColor: active()
                  ? p.rail
                    ? c().railActive
                    : c().paper
                  : "transparent",
                ...colorTransition(140),
              }}
              hoverStyle={{ backgroundColor: p.rail ? c().railHover : c().hover }}
            >
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: active() ? 600 : 400,
                  color: p.rail
                    ? active()
                      ? "#fff"
                      : c().railText
                    : active()
                      ? c().accent
                      : c().text,
                }}
              >
                {name()}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

const swatches = [
  "#197b83",
  "#7257bc",
  "#bb536c",
  "#3068bf",
  "#ba5c25",
  "#25785c",
  "#9952a5",
  "#2672a8",
  "#337262",
];

function swatch(s: string) {
  let hash = 0;

  for (const char of s) {
    hash = (hash * 33 + char.charCodeAt(0)) % swatches.length;
  }

  return swatches[hash];
}

export function Avatar(p: {
  name: string;
  src?: string;
  size?: number;
  square?: boolean;
  cornerRadius?: number;
  presence?: { status: Presence; backgroundColor: string };
}) {
  const radius = () => p.cornerRadius ?? (p.square ? 7 : 12);

  return (
    <View
      style={{
        width: p.size ?? 34,
        height: p.size ?? 34,
        flexShrink: 0,
        backgroundColor: p.src ? "transparent" : swatch(p.name),
        borderRadius: radius(),
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <If when={!p.src}>
        <Text style={{ color: "#fff", fontSize: (p.size ?? 34) * 0.48, fontWeight: 600 }}>
          {Array.from(p.name.trim())[0]?.toUpperCase() || "?"}
        </Text>
      </If>

      <If when={p.src}>
        <Image
          testID="avatar-image"
          src={p.src}
          style={{
            width: p.size ?? 34,
            height: p.size ?? 34,
            borderRadius: radius(),
            objectFit: "cover",
          }}
        />
      </If>

      <If when={p.presence}>
        {(presence) => (
          <View
            testID="avatar-presence"
            style={{
              position: "absolute",
              bottom: -2,
              right: -2,
              padding: 1,
              borderRadius: 6,
              backgroundColor: presence().backgroundColor,
              pointerEvents: "none",
            }}
          >
            <PresenceDot status={presence().status} size={10} />
          </View>
        )}
      </If>
    </View>
  );
}

export function authorName(
  message: { uid?: string; author?: string },
  me: { id: string; name: string },
) {
  return message.uid === me.id ? me.name : message.author || t("message.systemAuthor");
}

export function userLocalTime(offset: number) {
  const local = new Date(Date.now() + offset * 3_600_000);
  const hours = String(local.getUTCHours()).padStart(2, "0");
  const minutes = String(local.getUTCMinutes()).padStart(2, "0");
  const sign = offset >= 0 ? "+" : "";
  return `${hours}:${minutes} (UTC${sign}${offset})`;
}

export function MentionBadge(p: {
  kind: "user" | "channel";
  value: string;
  displayName?: string;
  selfUsername: string;
  showTooltip?: boolean;
  onPress?: () => void;
}) {
  const isAll = () => p.kind === "user" && p.value === "all";
  const isHere = () => p.kind === "user" && p.value === "here";
  const isSpecial = () => isAll() || isHere();
  const isSelf = () =>
    p.kind === "user" &&
    !!p.selfUsername &&
    p.value.toLowerCase() === p.selfUsername.toLowerCase();
  const label = () =>
    isAll()
      ? "@all"
      : isHere()
        ? "@here"
        : p.kind === "user"
          ? "@" + (p.displayName || p.value)
          : "#" + p.value;
  const tipText = () =>
    isAll() ? t("mention.allTooltip") : isHere() ? t("mention.hereTooltip") : label();
  const bg = () =>
    isSpecial()
      ? c().mentionAllBg
      : isSelf()
        ? c().tint
        : p.kind === "user"
          ? c().info
          : c().panel;
  const fg = () =>
    isSpecial()
      ? c().mentionAllText
      : isSelf()
        ? c().accent
        : p.kind === "user"
          ? c().infoText
          : c().ink;
  return (
    <View
      testID={"mention-" + p.kind + "-" + p.value}
      role={p.onPress ? "button" : undefined}
      copyText={(p.kind === "user" ? "@" : "#") + p.value}
      tooltip={
        p.showTooltip !== false ? (
          <Tip text={tipText()} placement="top" delay={200} />
        ) : undefined
      }
      onPress={p.onPress}
      style={{
        paddingHorizontal: 4,
        paddingVertical: 0,
        borderRadius: 4,
        backgroundColor: bg(),
        cursor: p.onPress ? "pointer" : "default",
      }}
    >
      <Text
        style={{
          fontSize: 14,
          lineHeight: 20,
          fontWeight: isSpecial() || isSelf() ? 700 : 600,
          color: fg(),
        }}
      >
        {label()}
      </Text>
    </View>
  );
}

export function RoleBadge(p: { testID?: string; label: string; roles: string[] }) {
  const shown = () =>
    p.roles.length > 1 ? `${p.roles[0]} +${p.roles.length - 1}` : p.roles[0];
  return (
    <View
      testID={p.testID}
      tooltip={<Tip text={p.label} placement="top" delay={200} maxWidth={280} />}
      style={{
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: c().roleBg,
      }}
    >
      <Text style={{ fontSize: 11, fontWeight: 700, color: c().text }}>{shown()}</Text>
    </View>
  );
}

export function Action(p: {
  id?: string;
  label: string;
  accessibilityLabel?: string;
  tooltip?: string;
  primary?: boolean;
  disabled?: boolean;
  loading?: boolean;
  action: () => void;
}) {
  return (
    <View
      role="button"
      testID={p.id}
      accessibilityLabel={p.accessibilityLabel}
      accessibilityState={p.loading !== undefined ? { busy: p.loading } : undefined}
      focusVisibleStyle={{
        outlineWidth: 2,
        outlineColor: p.primary ? "#fff" : c().accent,
        outlineOffset: -3,
      }}
      tooltip={p.tooltip ? <Tip text={p.tooltip} /> : undefined}
      disabled={p.disabled || p.loading}
      onPress={() => p.action()}
      style={{
        paddingHorizontal: 14,
        height: 35,
        flexShrink: 0,
        borderRadius: 8,
        cursor: "pointer",
        ...(p.loading ? { flexDirection: "row", gap: 8 } : {}),
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: p.primary ? c().solid : c().panel,
        ...pressTransition(),
      }}
      hoverStyle={{ opacity: 0.88 }}
      activeStyle={{ opacity: 0.78, scale: 0.97 }}
      disabledStyle={{ opacity: p.loading ? 1 : 0.45 }}
    >
      <If when={p.loading}>
        <Spinner
          size={16}
          color={p.primary ? "#fff" : c().accent}
          trackColor={p.primary ? "#ffffff55" : c().border}
        />
      </If>

      <Text style={{ fontSize: 14, fontWeight: 600, color: p.primary ? "#fff" : c().text }}>
        {p.label}
      </Text>
    </View>
  );
}

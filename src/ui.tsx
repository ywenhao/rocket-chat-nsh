import { Canvas, Image, locale, Path2D, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { languages, type Language } from "./language";
import { colorTransition, pressTransition } from "./motion";
import { modes, palette as c, type Theme } from "./theme";

const paths = {
  system: "M4 4H20Q22 4 22 6V16H2V6Q2 4 4 4ZM12 16V20M8 20H16",
  light:
    "M16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12ZM12 2V4M12 20V22M22 12H20M4 12H2M5 5L6.5 6.5M19 19L17.5 17.5M5 19L6.5 17.5M19 5L17.5 6.5",
  dark: "M20.7 15A9 9 0 1 1 9 3.3A9 9 0 0 0 20.7 15Z",
  plus: "M12 4V20M4 12H20",
  minimize: "M3 12H21",
  maximize: "M4 4H20V20H4Z",
  restore: "M4 8H16V20H4ZM8 8V4H20V16H16",
  windowClose: "M4 4L20 20M20 4L4 20",
  close: "M6 6L18 18M18 6L6 18",
  left: "M15 5L8 12L15 19",
  right: "M9 5L16 12L9 19",
  down: "M5 9L12 16L19 9",
  up: "M5 15L12 8L19 15",
  translate: "M4 5H14M9 3V5M6 5Q7 11 13 14M12 5Q10 11 5 14M13 19L17 10L21 19M14.5 16H19.5",
  menu: "M3 6H21M3 12H21M3 18H21",
  more: "M5 11A1 1 0 1 1 5 13A1 1 0 1 1 5 11M12 11A1 1 0 1 1 12 13A1 1 0 1 1 12 11M19 11A1 1 0 1 1 19 13A1 1 0 1 1 19 11",
  mail: "M4 4H20Q22 4 22 6V18Q22 20 20 20H4Q2 20 2 18V6Q2 4 4 4ZM3 6L12 13L21 6",
  check: "M5 12L10 17L20 6",
  calendar: "M5 5H19Q21 5 21 7V19Q21 21 19 21H5Q3 21 3 19V7Q3 5 5 5ZM7 3V7M17 3V7M3 10H21",
  download: "M12 3V15M7 10L12 15L17 10M4 15V20H20V15",
  refresh: "M21 5V11H15M20.5 10A8.5 8.5 0 1 0 20 16",
  hash: "M10 3L6 21M18 3L14 21M4 8H21M3 16H20",
  lock: "M5 10H19V21H5ZM8 10V7A4 4 0 0 1 16 7V10M12 14V17",
  team: "M15 8A4 4 0 1 1 7 8A4 4 0 1 1 15 8ZM3 20V18Q3 14 11 14Q19 14 19 18V20M18 5Q23 8 18 11M20 14Q23 15 23 19",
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
  thread: "M4 5H17Q19 5 19 7V13Q19 15 17 15H10L6 18V15H4Q2 15 2 13V7Q2 5 4 5ZM11 19H20Q22 19 22 17V11",
  pin: "M9 4H15L14 10L18 13V15H6V13L10 10ZM12 15V21",
  forward: "M15 5L21 11L15 17M21 11H9Q4 11 4 16V19",
  users:
    "M15 8A4 4 0 1 1 7 8A4 4 0 1 1 15 8ZM3 20V18Q3 14 11 14Q19 14 19 18V20M17 5A3 3 0 0 1 17 11M20 14Q23 15 23 19",
  unread: "M4 6H20Q22 6 22 8V16Q22 18 20 18H4Q2 18 2 16V8Q2 6 4 6ZM4 8L12 13L20 8",
  chat: "M4 16C-1 10 4 3 12 3C18 3 22 7 22 12C22 18 15 21 8 19L3 21ZM8 11V12M12 11V12M16 11V12",
};
export type Glyph = keyof typeof paths;

export function Icon(p: { name: Glyph; color?: string; size?: number; fill?: boolean }) {
  return (
    <Canvas
      style={{ width: p.size ?? 18, height: p.size ?? 18, flexShrink: 0 }}
      draw={(ctx, size) => {
        ctx.scale(size.width / 24, size.height / 24);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = p.name === "bold" ? 3 : 1.8;
        ctx.strokeStyle = ctx.fillStyle = p.color ?? c().text;
        const path = new Path2D(paths[p.name]);
        if (p.fill) ctx.fill(path);
        ctx.stroke(path);
      }}
    />
  );
}

export function Tool(p: {
  label: string;
  icon: Glyph;
  action: () => void;
  id?: string;
  color?: string;
  size?: number;
  active?: boolean;
  disabled?: boolean;
  rail?: boolean;
  filled?: boolean;
}) {
  return (
    <View
      testID={p.id}
      role="button"
      accessibilityLabel={p.label}
      tooltip={p.label}
      disabled={p.disabled}
      onPress={() => p.action()}
      style={{
        width: 32,
        height: 32,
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
          const name = () => (language() === "en" ? t("language.english") : t("language.chinese"));
          return (
            <View
              role="button"
              testID={"language-" + language()}
              accessibilityLabel={t("language.choose", { name: name() })}
              accessibilityState={{ selected: active() }}
              onPress={() => p.select(language())}
              style={{
                height: 31,
                paddingHorizontal: 10,
                justifyContent: "center",
                cursor: "pointer",
                borderRadius: 7,
                backgroundColor: active() ? (p.rail ? c().railActive : c().paper) : "transparent",
                ...colorTransition(140),
              }}
              hoverStyle={{ backgroundColor: p.rail ? c().railHover : c().hover }}
            >
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: active() ? 600 : 400,
                  color: p.rail ? (active() ? "#fff" : c().railText) : active() ? c().accent : c().text,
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
  for (const char of s) hash = (hash * 33 + char.charCodeAt(0)) % swatches.length;
  return swatches[hash];
}

export function Avatar(p: { name: string; src?: string; size?: number; square?: boolean }) {
  return (
    <View
      style={{
        width: p.size ?? 34,
        height: p.size ?? 34,
        flexShrink: 0,
        backgroundColor: swatch(p.name),
        borderRadius: p.square ? 7 : 12,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <Text style={{ color: "#fff", fontSize: (p.size ?? 34) * 0.48, fontWeight: 600 }}>
        {Array.from(p.name.trim())[0]?.toUpperCase() || "?"}
      </Text>
      <If when={p.src}>
        <Image
          testID="avatar-image"
          src={p.src}
          style={{
            position: "absolute",
            width: p.size ?? 34,
            height: p.size ?? 34,
            borderRadius: p.square ? 7 : 12,
            objectFit: "cover",
          }}
        />
      </If>
    </View>
  );
}

export function authorName(message: { uid?: string; author?: string }, me: { id: string; name: string }) {
  return message.uid === me.id ? me.name : message.author || t("message.systemAuthor");
}

export function Action(p: {
  id?: string;
  label: string;
  accessibilityLabel?: string;
  tooltip?: string;
  primary?: boolean;
  disabled?: boolean;
  action: () => void;
}) {
  return (
    <View
      role="button"
      testID={p.id}
      accessibilityLabel={p.accessibilityLabel}
      tooltip={p.tooltip}
      disabled={p.disabled}
      onPress={() => p.action()}
      style={{
        paddingHorizontal: 14,
        height: 35,
        flexShrink: 0,
        borderRadius: 8,
        cursor: "pointer",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: p.primary ? c().solid : c().panel,
        ...pressTransition(),
      }}
      hoverStyle={{ opacity: 0.88 }}
      activeStyle={{ opacity: 0.78, scale: 0.97 }}
      disabledStyle={{ opacity: 0.45 }}
    >
      <Text style={{ fontSize: 14, fontWeight: 600, color: p.primary ? "#fff" : c().text }}>{p.label}</Text>
    </View>
  );
}

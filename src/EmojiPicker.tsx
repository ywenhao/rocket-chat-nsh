import {
  computed,
  effect,
  Image,
  List,
  signal,
  Storage,
  Text,
  View,
  windowSize,
  type ListRef,
} from "nsh";
import { Input, Popover } from "nsh/base";
import { t } from "nsh/i18n";
import { allPickerEmojis, type EmojiCategory, type PickerEmoji } from "./emojiData";
import { pressTransition } from "./motion";
import { useDismiss } from "./overlay";
import {
  customEmojiUrl,
  emojiQuery,
  quickReactions,
  reactionGlyph,
  searchPickerEmojis,
  stripColons,
} from "./reactions";
import { palette as c } from "./theme";
import { Icon, Tip, useMainPopup, type Glyph } from "./ui";
import type { Workspace } from "./workspace";

type Category = EmojiCategory | "recent" | "custom";
type Tone = (typeof tones)[number];

const categories: readonly { id: Category; icon: Glyph }[] = [
  { id: "recent", icon: "clock" },
  { id: "people", icon: "smile" },
  { id: "nature", icon: "leaf" },
  { id: "food", icon: "burger" },
  { id: "activity", icon: "ball" },
  { id: "travel", icon: "airplane" },
  { id: "objects", icon: "bulb" },
  { id: "symbols", icon: "percent" },
  { id: "flags", icon: "flag" },
  { id: "custom", icon: "rocket" },
];

const tones = [0, 1, 2, 3, 4, 5] as const;
const hands = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];
const columns = 9;
const cellSize = 36;
const width = columns * cellSize + 18;
const maxRecent = 27;
const recentKey = "recentEmojis:v1";
const toneKey = "emojiTone:v1";
const recent = signal<string[]>([]);
const tone = signal<Tone>(0);
let preferences: Promise<void> | undefined;

function loadPreferences() {
  return (preferences ??= Promise.all([
    Storage.getItem(recentKey)
      .then((raw) => {
        const saved: unknown = raw ? JSON.parse(raw) : [];

        if (Array.isArray(saved)) {
          recent.set(
            saved
              .filter((item): item is string => typeof item === "string")
              .slice(0, maxRecent),
          );
        }
      })
      .catch(() => {}),
    Storage.getItem(toneKey)
      .then((raw) => {
        const saved = tones.find((value) => String(value) === raw);
        if (saved !== undefined) {
          tone.set(saved);
        }
      })
      .catch(() => {}),
  ]).then(() => {}));
}

export function rememberEmoji(token: string) {
  void loadPreferences()
    .then(() => {
      const next = [token, ...recent().filter((item) => item !== token)].slice(0, maxRecent);
      recent.set(next);
      return Storage.setItem(recentKey, JSON.stringify(next));
    })
    .catch(() => {});
}

interface EmojiChoice {
  code: string;
  glyph: string;
  image?: string;
}

interface EmojiRow {
  id: string;
  category?: Category;
  items: readonly EmojiChoice[];
}

function rowsFor(items: readonly EmojiChoice[], category?: Category): EmojiRow[] {
  const rows: EmojiRow[] = [];

  for (let offset = 0; offset < items.length; offset += columns) {
    rows.push({
      id: (category ?? "search") + "-" + offset,
      category,
      items: items.slice(offset, offset + columns),
    });
  }

  return rows;
}

function applyTone(item: EmojiChoice): EmojiChoice {
  if (!tone() || item.image) {
    return item;
  }

  const code = item.code + "_tone" + tone();
  const token = ":" + code + ":";
  const glyph = reactionGlyph(token);
  return glyph === token ? item : { code, glyph };
}

function EmojiFace(p: { emoji: EmojiChoice; size: number }) {
  const failed = signal("");
  const source = () => (failed() === p.emoji.image ? undefined : p.emoji.image);

  return (
    <If
      when={source()}
      else={
        <Text
          style={{
            fontSize: p.emoji.image ? 10 : p.size,
            color: c().ink,
            maxWidth: p.emoji.image ? p.size + 7 : undefined,
            numberOfLines: 1,
          }}
        >
          {p.emoji.glyph}
        </Text>
      }
    >
      {(src) => (
        <Image
          src={src()}
          onError={() => failed.set(src())}
          style={{ width: p.size, height: p.size, objectFit: "contain" }}
        />
      )}
    </If>
  );
}

export function emojiPopupStyle() {
  return {
    backgroundColor: c().paper,
    borderRadius: 7,
    boxShadow: "0 4px 18px #11182733",
  };
}

let staticCategoryRows:
  | { withPeopleHeader: EmojiRow[]; withoutPeopleHeader: EmojiRow[] }
  | undefined;
let strippedGlyphMap: Map<string, PickerEmoji> | undefined;

function getStaticCategoryRows() {
  if (!staticCategoryRows) {
    const catalog = allPickerEmojis();
    const grouped = new Map<Category, PickerEmoji[]>();

    for (let i = 0; i < catalog.length; i++) {
      const item = catalog[i];
      const bucket = grouped.get(item.category);
      if (bucket) {
        bucket.push(item);
      } else {
        grouped.set(item.category, [item]);
      }
    }

    const withPeopleHeader: EmojiRow[] = [];
    const withoutPeopleHeader: EmojiRow[] = [];

    for (const { id } of categories) {
      if (id === "recent" || id === "custom") {
        continue;
      }

      const items = grouped.get(id);
      if (!items?.length) {
        continue;
      }

      const rows = rowsFor(items, id);
      const header: EmojiRow = { id: id + "-header", category: id, items: [] };
      withPeopleHeader.push(header, ...rows);

      if (id === "people") {
        withoutPeopleHeader.push(...rows);
      } else {
        withoutPeopleHeader.push(header, ...rows);
      }
    }

    staticCategoryRows = { withPeopleHeader, withoutPeopleHeader };
  }

  return staticCategoryRows;
}

function getStrippedGlyphMap() {
  if (!strippedGlyphMap) {
    strippedGlyphMap = new Map();

    for (const entry of allPickerEmojis()) {
      const stripped = entry.glyph.replace(/\uFE0F/g, "");
      if (!strippedGlyphMap.has(stripped)) {
        strippedGlyphMap.set(stripped, entry);
      }
    }
  }

  return strippedGlyphMap;
}

export function EmojiPicker(p: {
  w: Workspace;
  onSelect: (emoji: { token: string; text: string }) => void;
  close: () => void;
  quick?: boolean;
  searchId?: string;
}) {
  void loadPreferences();
  void p.w.loadCustomEmojis();
  const query = signal("");
  const active = signal<Category>("people");
  const tonesOpen = signal(false);
  const preview = signal<EmojiChoice | null>(null);
  let list: ListRef | undefined;

  useDismiss(() => true, p.close, 19);
  const declaredCustom = computed(() =>
    p.w.customEmojis().flatMap((item) => {
      const image = customEmojiUrl(p.w.client.base, item.name, [item]);
      if (!image) {
        return [];
      }

      const terms = [item.name, ...item.aliases]
        .filter((code): code is string => typeof code === "string")
        .map(emojiQuery);

      return [
        {
          code: item.name,
          glyph: ":" + item.name + ":",
          image,
          aliases: item.aliases,
          terms,
        },
      ];
    }),
  );

  const declaredCustomByCode = computed(
    () => new Map(declaredCustom().map((item) => [item.code, item])),
  );

  const recents = computed(() => {
    const customByCode = declaredCustomByCode();
    const choices = recent().flatMap((token): EmojiChoice[] => {
      if (token.startsWith(":") && token.endsWith(":")) {
        const code = stripColons(token);
        const custom = customByCode.get(code);
        if (custom) {
          return [custom];
        }

        const glyph = reactionGlyph(token);
        return glyph === token ? [] : [{ code, glyph }];
      }

      // Existing installations saved Unicode glyphs for native emoji.
      const glyph = token.replace(/\uFE0F/g, "");
      const item = getStrippedGlyphMap().get(glyph);
      return item ? [applyTone(item)] : [];
    });

    const seen = new Set<string>();
    return choices.filter(({ code }) => {
      if (seen.has(code)) {
        return false;
      }

      seen.add(code);
      return true;
    });
  });

  const browse = computed(() => {
    const rec = recents();
    const custom = declaredCustom();
    const staticRows = getStaticCategoryRows();
    const baseRows = rec.length ? staticRows.withPeopleHeader : staticRows.withoutPeopleHeader;

    if (!rec.length && !custom.length) {
      return baseRows;
    }

    const out: EmojiRow[] = [];

    if (rec.length) {
      out.push(
        { id: "recent-header", category: "recent", items: [] },
        ...rowsFor(rec, "recent"),
      );
    }

    out.push(...baseRows);

    if (custom.length) {
      out.push(
        { id: "custom-header", category: "custom", items: [] },
        ...rowsFor(custom, "custom"),
      );
    }

    return out;
  });

  const normalizedQuery = computed(() => emojiQuery(query()));
  const searching = () => !!normalizedQuery();

  const matches = computed(() => {
    const q = normalizedQuery();
    if (!q) {
      return [];
    }

    const custom = declaredCustom().filter((item) =>
      item.terms.some((term) => term.includes(q)),
    );

    if (!custom.length) {
      return searchPickerEmojis(q);
    }

    const customCodes = new Set(custom.map((item) => item.code.toLowerCase()));
    return [...custom, ...searchPickerEmojis(q).filter((item) => !customCodes.has(item.code))];
  });

  const rows = computed(() => (searching() ? rowsFor(matches()) : browse()));

  function changeQuery(next: string) {
    query.set(next);
    preview.set(null);
    queueMicrotask(() => list?.scrollToOffset({ offset: 0, animated: false }));
  }

  function goTo(category: Category) {
    const index = browse().findIndex((row) => row.category === category && row.items.length);
    if (index < 0) {
      return;
    }

    query.set("");
    preview.set(null);
    active.set(category);
    queueMicrotask(() => list?.scrollToIndex({ index, animated: false }));
  }

  function choose(option: EmojiChoice) {
    const token = ":" + option.code + ":";
    rememberEmoji(token);
    p.onSelect({ token, text: option.image ? token + " " : option.glyph });
  }

  return (
    <View
      testID="emoji-picker"
      style={{
        width,
        height: Math.min(482, windowSize().height - 100),
        borderRadius: 7,
        borderWidth: 1,
        borderColor: c().border,
        backgroundColor: c().paper,
        overflow: "hidden",
      }}
    >
      <If when={p.quick}>
        <View
          testID="quick-react-bar"
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            paddingHorizontal: 9,
            paddingTop: 5,
          }}
        >
          <Each of={quickReactions}>
            {(token) => {
              const option = () =>
                applyTone({ code: stripColons(token()), glyph: reactionGlyph(token()) });
              return (
                <View
                  role="button"
                  testID={"quick-react-" + stripColons(token())}
                  accessibilityLabel={token()}
                  tooltip={<Tip text={token()} />}
                  onPress={() => choose(option())}
                  style={{
                    width: cellSize,
                    height: 29,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 5,
                  }}
                  hoverStyle={{ backgroundColor: c().hover }}
                >
                  <EmojiFace emoji={option()} size={19} />
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      <View style={{ marginHorizontal: 12, marginTop: 12, flexShrink: 0 }}>
        <Input
          testID={p.searchId ?? "emoji-search"}
          accessibilityLabel={t("composer.searchEmoji")}
          autoFocus
          value={query()}
          placeholder={t("composer.searchEmoji")}
          onChange={(e) => changeQuery(e.value)}
          onSubmit={() => {
            const first = matches()[0];
            if (first) {
              choose(applyTone(first));
            }
          }}
          style={{
            height: 39,
            fontSize: 14,
            color: c().ink,
            placeholderColor: c().muted,
            borderWidth: 1,
            borderColor: c().line,
            borderRadius: 4,
            paddingLeft: 12,
            paddingRight: 34,
            backgroundColor: c().paper,
          }}
        />

        <View style={{ pointerEvents: "none", position: "absolute", right: 12, top: 11 }}>
          <Icon name="search" size={17} color={c().text} />
        </View>
      </View>

      <View
        role="tablist"
        style={{
          height: 51,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          borderBottomWidth: 1,
          borderBottomColor: c().border,
        }}
      >
        <Each of={categories} key={(category) => category.id}>
          {(category) => {
            const selected = () => !searching() && active() === category().id;
            const disabled = () =>
              (category().id === "recent" && !recents().length) ||
              (category().id === "custom" && !declaredCustom().length);
            const label = () => t(`emoji.cat_${category().id}`);

            return (
              <View
                role="tab"
                testID={"emoji-tab-" + category().id}
                accessibilityLabel={label()}
                accessibilityState={{ selected: selected() }}
                tooltip={<Tip text={label()} />}
                disabled={disabled()}
                onPress={() => goTo(category().id)}
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 4,
                  cursor: "pointer",
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: selected() ? c().line : "transparent",
                }}
                hoverStyle={{ backgroundColor: c().hover }}
                disabledStyle={{ opacity: 0.45 }}
              >
                <Icon name={category().icon} size={16} color={c().ink} />
              </View>
            );
          }}
        </Each>
      </View>

      <List
        ref={(node) => {
          list = node;
        }}
        testID="emoji-grid"
        each={rows()}
        keyExtractor={(row) => row.id}
        estimatedItemSize={cellSize}
        smoothWheel
        style={{ flex: 1, minHeight: 0 }}
        contentStyle={{ paddingHorizontal: 8, paddingTop: 6 }}
        empty={
          <Text style={{ textAlign: "center", padding: 16, color: c().muted }}>
            {t("emoji.noResults")}
          </Text>
        }
        onViewableItemsChange={({ viewableItems }) => {
          if (searching() || !viewableItems.length) {
            return;
          }

          const last = viewableItems.at(-1);
          const first = viewableItems[0];
          const category = (last?.index === rows().length - 1 ? last.item : first.item)
            .category;
          if (category) {
            active.set(category);
          }
        }}
      >
        {(row) => (
          <View style={{ height: cellSize, flexDirection: "row", alignItems: "center" }}>
            <If
              when={row().items.length}
              else={
                <Text
                  style={{
                    paddingHorizontal: 6,
                    fontSize: 12,
                    color: c().muted,
                    fontWeight: 600,
                  }}
                >
                  {t(`emoji.cat_${row().category ?? "people"}`)}
                </Text>
              }
            >
              <Each of={row().items} key={(item) => item.code}>
                {(item) => {
                  const option = computed(() =>
                    row().category === "recent" ? item() : applyTone(item()),
                  );

                  const name = computed(() => ":" + option().code + ":");

                  return (
                    <View
                      role="button"
                      testID={"emoji-item-" + item().code}
                      accessibilityLabel={name()}
                      onMouseEnter={() => preview.set(option())}
                      onMouseLeave={() => preview.set(null)}
                      onPress={() => choose(option())}
                      tooltip={<Tip text={name()} />}
                      style={{
                        width: cellSize,
                        height: cellSize,
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        borderRadius: 5,
                      }}
                      hoverStyle={{ backgroundColor: c().hover }}
                    >
                      <EmojiFace emoji={option()} size={23} />
                    </View>
                  );
                }}
              </Each>
            </If>
          </View>
        )}
      </List>

      <View
        style={{
          height: 61,
          flexShrink: 0,
          paddingHorizontal: 12,
          gap: 6,
          backgroundColor: c().panel,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <If
          when={tonesOpen()}
          else={
            <>
              <View
                style={{
                  flex: 1,
                  minWidth: 0,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <If when={preview()}>
                  {(item) => (
                    <>
                      <EmojiFace emoji={item()} size={28} />
                      <Text
                        testID="emoji-preview"
                        style={{ flex: 1, fontSize: 12, color: c().text, numberOfLines: 1 }}
                      >
                        {":" + item().code + ":"}
                      </Text>
                    </>
                  )}
                </If>
              </View>

              <View
                role="button"
                testID="emoji-skin-tone"
                accessibilityLabel={t("emoji.skinTone")}
                onPress={() => tonesOpen.set(true)}
                style={{
                  height: 36,
                  flexDirection: "row",
                  paddingHorizontal: 6,
                  alignItems: "center",
                  gap: 6,
                  borderRadius: 5,
                  cursor: "pointer",
                }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Text style={{ fontSize: 12, fontWeight: 600, color: c().muted }}>
                  {t("emoji.skinTone")}
                </Text>

                <Text style={{ fontSize: 23 }}>{hands[tone()]}</Text>
              </View>
            </>
          }
        >
          <Text style={{ fontSize: 12, color: c().muted }}>{t("emoji.skinTone")}</Text>

          <Each of={tones}>
            {(value) => (
              <View
                role="button"
                testID={"emoji-tone-" + value()}
                accessibilityLabel={t(`emoji.tone_${value()}`)}
                accessibilityState={{ selected: tone() === value() }}
                tooltip={<Tip text={t(`emoji.tone_${value()}`)} />}
                onPress={() => {
                  const selected = value();
                  void loadPreferences()
                    .then(() => {
                      tone.set(selected);
                      return Storage.setItem(toneKey, String(selected));
                    })
                    .catch(() => {});
                  preview.set(null);
                  tonesOpen.set(false);
                }}
                style={{
                  width: 34,
                  height: 36,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 5,
                  backgroundColor: tone() === value() ? c().line : "transparent",
                  cursor: "pointer",
                }}
                hoverStyle={{ backgroundColor: c().hover }}
              >
                <Text style={{ fontSize: 23 }}>{hands[value()]}</Text>
              </View>
            )}
          </Each>
        </If>
      </View>
    </View>
  );
}

export function EmojiPickerButton(p: {
  id: string;
  w: Workspace;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  insert: (text: string) => void;
}) {
  useMainPopup(
    () => p.open && !p.disabled,
    () => p.onOpenChange(false),
  );

  effect(() => {
    if (p.disabled && p.open) {
      p.onOpenChange(false);
    }
  });

  return (
    <Popover
      open={p.open && !p.disabled}
      onOpenChange={({ open }) => p.onOpenChange(open && !p.disabled)}
      placement="top"
      align="start"
      offset={6}
      popupStyle={emojiPopupStyle()}
      trigger={
        <View
          testID={p.id}
          role="button"
          accessibilityLabel={t("composer.emoji")}
          accessibilityState={{ expanded: p.open }}
          tooltip={<Tip text={t("composer.emoji")} />}
          disabled={p.disabled}
          style={{
            width: 32,
            height: 32,
            flexShrink: 0,
            borderRadius: 7,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            backgroundColor: p.open ? c().tint : "transparent",
            ...pressTransition(),
          }}
          hoverStyle={{ backgroundColor: c().hover }}
          disabledStyle={{ opacity: 0.35 }}
        >
          <Icon name="smile" color={p.open ? c().accent : c().text} />
        </View>
      }
    >
      <EmojiPicker
        w={p.w}
        close={() => p.onOpenChange(false)}
        onSelect={({ text }) => {
          p.onOpenChange(false);
          if (!p.disabled) {
            p.insert(text);
          }
        }}
      />
    </Popover>
  );
}

// The one Reply on every Needs-you row and shown card (everything-in-needs-you-takes-a-reply, docs/needs-you.md#reply-to-anything):
// a quiet link in the row's own button line, and the field it opens under the row. The two are separate so a one-line
// row keeps its line; they share the item's draft, which says whether the field is open.
import { useMemo, useState, useSyncExternalStore } from "react";
import { View, type TextStyle, type ViewStyle } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { ownerPaseoForAgent, useRoutedRpc as useRpc } from "./fleet";
import { replyItemRpc } from "../shared/contracts";
import { REPLY_MAX, replyDraftKey, type ReplyTarget } from "../shared/item-reply";
import { keyIn } from "../shared/secret-shape";
import { saysMore } from "../shared/words";
import { FIELD_VALUE_MAX } from "../shared/alerts";
import type { ImageUpload } from "../shared/images";
import { errorText } from "../shared/errors";
import { age } from "../shared/inbox";
import { useText } from "./i18n";
import { Text } from "./text";
import { Button, SubmitScope, text, type Theme } from "./kit";
import { withAlpha } from "./theme";
import { NoteLink } from "./note-link";
import { clearDraft, useDraft } from "./question-draft";
import { setImages } from "./reply-draft";
import { ImageField, sendable, useImageAttachments, wordsToSend } from "./image-attach";
import { DictatedField } from "./dictation";
import { PRIMARY_FORM } from "./dock";
import { putInField } from "./field-handoff";
import { pushToast } from "./toast-store";

export type ItemReplyOf = {
  target: ReplyTarget;
  /** The item's title, for screen readers. */
  title: string;
  /** When the developer last replied (the server's mark). */
  repliedAt?: string | null;
  /** The row's own secret field: `id` is its item, `name` what it asks for. A key typed in the Reply is never sent. */
  secret?: { id: string; name: string } | null;
  /** A permission ask: denies it first, and every control says so. */
  deny?: () => Promise<unknown>;
};

/**
 * Replies this app sent, drawn at the click, before the server's mark comes back. With the title they were about, as the
 * server keeps them (`repliedAt`): a key's next item is a new one, and nobody has replied to it.
 */
const sent = new Map<string, { at: number; title: string }>();
const watchers = new Set<() => void>();
const mark = (key: string, title: string, at: number) => { sent.set(key, { at, title }); for (const f of watchers) f(); };
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };
const useSent = (key: string, title: string) => useSyncExternalStore(watch, () => { const s = sent.get(key); return s?.title === title ? s.at : null; }, () => null);
/** Tests: forget what this app sent. */
export const forgetSentReplies = () => { sent.clear(); once.clear(); for (const f of watchers) f(); };

/** One id per Send, kept for its retry (same item and title, same words, same images), so a reply whose answer got lost isn't sent twice. */
const once = new Map<string, { title: string; words: string; images: readonly string[]; id: string }>();
/** Sends a Reply about an item through follow.reply-item and marks it here; the boxes already beside a card use it too. */
export function useSendItemReply() {
  const send = useRpc(replyItemRpc);
  return useMemo(() => async ({ target, title, secret }: Pick<ItemReplyOf, "target" | "title" | "secret">, words: string, images?: { data: string; mimeType: string }[]) => {
    const key = replyDraftKey(target, !!secret);
    const held = once.get(key);
    const shots = (images ?? []).map(i => i.data);
    const id = held?.words === words && held.title === title && held.images.length === shots.length && held.images.every((d, i) => d === shots[i]) ? held.id : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    once.set(key, { title, words, images: shots, id });
    const at = Date.now();
    const to = await send({ target, words: words.trim(), replyId: id, ...(images?.length ? { images: images as ImageUpload[] } : {}) });
    once.delete(key); mark(key, title, at);
    return to;
  }, [send]);
}

const keyOf = (r: ItemReplyOf) => replyDraftKey(r.target, !!r.secret);

/** When the developer last replied, here or anywhere (0: never). */
function useReplied(reply: ItemReplyOf): number {
  const mine = useSent(keyOf(reply), reply.title);
  return Math.max(mine ?? 0, reply.repliedAt ? Date.parse(reply.repliedAt) : 0);
}
/** "You replied · 5m", alone where a reply box beside the item is already its form; nothing until a reply went. */
export function ReplyMark({ reply, theme, compact, style }: { reply: ItemReplyOf; theme: Theme; compact: boolean; style?: TextStyle }) {
  const tr = useText();
  const at = useReplied(reply);
  return at > 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: 18, ...style }}>{tr("needsYou.itemReply.youReplied", { age: age(new Date(at).toISOString(), Date.now()) })}</Text> : null;
}

/** The quiet Reply, and "You replied · 5m" once it went. `disabled` while the row's own action runs. */
export function ItemReplyLink({ reply, theme, compact, disabled = false }: { reply: ItemReplyOf; theme: Theme; compact: boolean; disabled?: boolean }) {
  const tr = useText();
  const key = keyOf(reply);
  const [draft, setDraft] = useDraft(key);
  const at = useReplied(reply);
  const label = tr(reply.deny ? "needsYou.itemReply.denyAndReply" : "needsYou.itemReply.reply");
  // Nothing to draw takes no room: an empty box would wrap to a line of its own on a narrow row.
  if (draft?.noteOpen && !at) return null;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
    {!draft?.noteOpen && <NoteLink icon="Reply" label={label} a11y={tr(reply.deny ? "needsYou.itemReply.denyAndReplyTo" : "needsYou.itemReply.replyTo", { title: reply.title })} disabled={disabled} onPress={() => setDraft({ noteOpen: true })} c={theme.colors} compact={compact} />}
    <ReplyMark reply={reply} theme={theme} compact={compact} />
  </View>;
}

/** The field Reply opens; nothing while it is closed. `style`: its room from the row above or the edge below. */
export function ItemReplyForm({ reply, theme, compact, style }: { reply: ItemReplyOf; theme: Theme; compact: boolean; style?: ViewStyle }) {
  const [draft] = useDraft(keyOf(reply));
  return draft?.noteOpen ? <OpenForm reply={reply} theme={theme} compact={compact} style={style} /> : null;
}

function deniedNotSent(e: unknown, go: () => Promise<void>, tr: ReturnType<typeof useText>) {
  pushToast("error", tr("needsYou.itemReply.deniedNotSent", { reason: errorText(e) }), [{ label: tr("common.retry"), onPress: () => { void go().catch(again => deniedNotSent(again, go, tr)); } }], { keep: true });
}

/** A permission ask's Reply: Deny, then the words. Its label and its Send both say so (the agent waits until it is answered). */
export function useDenyReply(agentId: string | null | undefined, request: { id: string; title: string }): ItemReplyOf | null {
  const mounted = usePaseo();
  if (!agentId) return null;
  return { target: { agentId, permission: request.title, request: request.id }, title: request.title,
    deny: () => (ownerPaseoForAgent(agentId) ?? mounted).agents.ref(agentId).respondToPermission({ requestId: request.id, response: { behavior: "deny" } as never }) };
}

function OpenForm({ reply, theme, compact, style }: { reply: ItemReplyOf; theme: Theme; compact: boolean; style?: ViewStyle }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const toast = useToast();
  const send = useSendItemReply();
  const key = keyOf(reply);
  const [draft, setDraft] = useDraft(key);
  const words = draft?.words ?? "";
  // A secret row's pasted images stay with the open field, like its words (never on the device).
  const img = useImageAttachments({ target: { kind: "reply", about: reply.target }, ...(reply.secret ? {} : { draft: key }) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const found = reply.secret ? keyIn(words, reply.secret.name) : null;
  const ready = sendable(words, img) && !busy && !found;
  // The kept copy goes here, not through the field's own save: closing the form unmounts it first.
  const dropImages = () => { img.clear(); if (!reply.secret) setImages(key, []); };
  const press = async () => {
    if (!ready) return;
    setBusy(true); setError(null);
    let gone = denied;
    const images = img.uploads(), said = wordsToSend(words, img, "message");
    const go = async () => {
      const to = await send(reply, said, images);
      if (images) dropImages();
      clearDraft(key, { words });
      // Words typed in another copy meanwhile keep the field open.
      setBusy(false);
      toast.show(to.agentTitle ? tr("needsYou.itemReply.sentTo", { agent: to.agentTitle }) : tr("needsYou.itemReply.sent"), { variant: "success" });
    };
    try {
      // The denial goes first: the agent is blocked on it, and would read nothing before it.
      if (reply.deny && !denied) { await reply.deny(); gone = true; setDenied(true); }
      await go();
    } catch (e) {
      setError(errorText(e)); setBusy(false);
      // The denial took the block (and this field) off the screen: the words stay sendable from the toast.
      if (reply.deny && gone) deniedNotSent(e, go, tr);
    }
  };
  const tooLong = !!found && found.length > FIELD_VALUE_MAX;
  const move = () => {
    if (!found || tooLong || !reply.secret || !putInField(reply.secret.id, found)) return;
    const rest = words.split(found).join("").trim();
    // What is left of "KEY=" or a pair of quotes says nothing on its own.
    if (saysMore(rest)) setDraft({ words: rest }); else clearDraft(key);
  };
  return <SubmitScope message compact={compact} enabled={ready} onSubmit={() => void press()} style={{ gap: 8, width: "100%", ...style }}>
    <View {...PRIMARY_FORM} style={{ gap: 8 }}>
      <ImageField model={img} theme={theme} compact={compact}>
        <DictatedField theme={theme} compact={compact} accessibilityLabel={tr("needsYou.itemReply.yourReplyTo", { title: reply.title })} placeholder={tr(reply.deny ? "needsYou.itemReply.sayWhatToDoInstead" : "needsYou.itemReply.yourReply")}
          autoFocus multiline maxLength={REPLY_MAX} value={words} editable={!busy} onChangeText={(v: string) => setDraft({ words: v })}
          style={{ minHeight: compact ? 66 : 58, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: words.trim() || img.images.length ? c.border : withAlpha(c.accent, 0.7), color: c.foreground, backgroundColor: c.surface0, fontSize: 14, lineHeight: 20, textAlignVertical: "top" }} />
      </ImageField>
      {!!found && <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Text style={[t.meta, { flexShrink: 1, color: c.foreground }]}>{tr("needsYou.itemReply.looksLikeTheSecret")}{tooLong ? ` ${tr("needsYou.itemReply.tooLongForTheField", { max: FIELD_VALUE_MAX })}` : ""}</Text>
        {!tooLong && <Button theme={theme} compact={compact} icon="KeyRound" title={tr("needsYou.itemReply.putItInTheField")} onPress={move} />}
      </View>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14 }}>
        <Button theme={theme} compact={compact} kind="primary" icon="Send" shortcut title={tr(reply.deny ? "needsYou.itemReply.denyAndSend" : "needsYou.itemReply.sendReply")} loading={busy} disabled={!ready} onPress={() => void press()} />
        <NoteLink icon="X" label={tr("needsYou.itemReply.cancel")} a11y={tr("needsYou.itemReply.closeWithoutSending")} disabled={busy} onPress={() => { clearDraft(key); dropImages(); }} c={c} compact={compact} />
      </View>
      {!!error && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{error}</Text>}
    </View>
  </SubmitScope>;
}

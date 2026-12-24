import { featureOnNow, useFeatureOn } from "./features";
import { useStartSetup } from "./source-setup";
import { PriorityLine } from "./priority-line";
import { RichText } from "./rich-text";
import { useKept } from "./kept";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useGrowHeight } from "./grow";
import { Platform, View, useWindowDimensions, type ViewStyle } from "react-native";
import { CopyBlock } from "./copy-text";
import { Pressable, Text } from "./text";
import { type PluginHostProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { BRAND_ICONS } from "./brand-icons";
import { ScrollView } from "./keyboard";
import { Field as TextField } from "./field";
import { AttachImageButton, ImageField, STILL_READING, useImageAttachments, type ImageAttachments } from "./image-attach";
import { imagesWord, imageTitle, ourLine } from "../shared/images";
import { agentSettingsRpc, dispatchPreviewRpc, dispatchRecordsRpc, dispatchRpc, dispatchSettingsRpc, dispatchSourcesRpc, dispatchUndoRpc, setDispatchSettingsRpc } from "../shared/contracts";
import { AS_IS, type ActionAgent, type DispatchPlan, type DispatchRecord, type DispatchSources } from "../shared/dispatch";
import type { Catalog } from "../shared/agent-settings";
import { isMac } from "../shared/search-key";
import {
  NEW_FIELD_ID, actionBar, homeRecords, keyTarget, kindIcon, moveSelection, newKey, newRows, recordLine, retryOf, rowSource, sourceLine, targetLine,
  UNDO_MINUTES, type NewRow,
  ambiguousNote,
} from "../shared/new-view";
import { followDispatch, isFollowed } from "./dispatch-toast";
import { bottomInset, errorText, Switch, useNow, useTopInset } from "./kit";
import { ActionRow, Choices, focusRing } from "./action-row";
import { inPickSearch } from "../shared/pick-list";
import { AfterDelay, Skeleton, Spinner, skeletonColor } from "./motion";
import { pushToast } from "./toast-store";
import { tint, withAlpha, type Colors, type Theme } from "./theme";
import { createHostSlot } from "./host-slot";
import { FILL, FullWindow } from "./full-window";
import { NEW_NAME, NEW_OF, NEW_WORK } from "../shared/new-name";
import { textNow, useText } from "./i18n";
import type { Tr } from "../shared/i18n";
import type { FleetCopy, FleetSources } from "./fleet";
import { assistantRpc } from "./assistant-host";
import { carryOverrides, defaultDispatchHost, dispatchHostOptions, hostReason, hostTag, hostWhyLine, lastDispatchHost, projectChoices, showHostRow, type DispatchHostOption, type HostWhy } from "../shared/dispatch-host";
import { DictatedField } from "./dictation";
import { hoverTitle } from "./hover-title";
import { ProjectMark, projectRef } from "./project-icon";
import { notedHost } from "./last-known";

/**
 * New (docs/dispatch.md): start work from a Linear issue, a GitHub issue or PR, a link or a sentence. One dialog over
 * everything on desktop (the sources on the left, everything about the chosen one on the right, the action bar across
 * the bottom), two screens on a phone (the list with the bar in thumb reach, then the preview). Opened from Home's
 * + New, the sidebar's New row, ⌘K and the New-from-anywhere key, all through `openNew` (one surface, one path).
 * new-reads-nothing-while-closed: nothing here runs until it opens; open, it reads the list once and a preview per
 * selection. Picking an action closes it at once (dispatch-is-quick): the toast that follows the dispatch
 * (client/dispatch-toast.ts) reads its one record only while it starts.
 */

// ---------- the request (new-opens-where-you-are: the host on screen shows it, client/host-slot.tsx) ----------

/**
 * `reopen`: a failed dispatch's remedy (its toast's Change agent / Change base) opens that field's choices. `note`: the
 * words the form opens with in its note for the agent (the Pull requests page's Send to an agent, invariant 371); the
 * developer can change or clear them, and nothing starts until they pick an action.
 */
export type NewRequest = { source?: string; reopen?: "agent" | "base" | null; note?: string;
  /** The host to start on (dispatch-starts-on-the-chosen-host, invariant 505): a retry of a dispatch on that host. */
  hostId?: string };
const slot = createHostSlot<NewRequest>();
/**
 * Opens New on the Home on screen. With none on screen (a chat in front, or only a Home Paseo keeps mounted behind),
 * the request is kept and `navigate` (default: the fallback) opens Home; its host shows it. Home passes
 * `navigate: null` for the `new` param it was opened with, so a request never navigates twice.
 */
// The one path in, so Dispatch off (invariant 242) opens nothing whichever entry point is left on screen.
export const openNew = (request: NewRequest = {}, opts?: { navigate?: ((r: NewRequest) => void) | null }) => { if (featureOnNow("dispatch")) slot.open(request, opts); };
/** index.client.tsx: how to reach a host when none is on screen. */
export const setNewFallback = (open: ((r: NewRequest) => void) | null) => slot.setFallback(open);
export const closeNew = () => slot.close();
/** Test seam. */
export const newRequestNow = () => slot.now();
/** Whether New is on screen now: the New key closes it only then, else it opens New where the developer is. */
export const newShowing = () => slot.showing();
/** Whether New is open (the sidebar row's active state, the key toggling it). */
export const useNewOpen = () => slot.useOpen();
/** Whether a request is open, without subscribing (toasts that New would cover). */
const newIsOpen = () => !!slot.now();

// ---------- small pieces ----------

/** The ambiguous note's project chips before "Other…" opens the full list. */
const CHOICES_SHOWN = 4;

const MONO = Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, monospace" });
type Hover = { hovered?: boolean; pressed?: boolean; focused?: boolean };

function Kbd({ label, c }: { label: string; c: Colors }) {
  if (Platform.OS !== "web") return null;
  return <View accessibilityElementsHidden importantForAccessibility="no" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 4, paddingHorizontal: 4, minWidth: 18, alignItems: "center" }}>
    <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 16, fontFamily: Platform.OS === "web" ? "system-ui, -apple-system, sans-serif" : undefined }}>{label}</Text>
  </View>;
}

/**
 * A value chip: tapping opens its choices (a trailing ▾), or, with `choice`, commits at once (no ▾: it's a choice, not
 * a menu). A guess is dashed in the muted foreground, which keeps 3:1 against the surface in both themes.
 */
function Chip({ label, icon, lead, onPress, c, compact, dashed, mono, accessibilityLabel, open, choice, tag }: { label: string; icon?: string; /** Drawn in place of `icon` (a project's own icon). */ lead?: ReactNode; onPress?: () => void; c: Colors; compact: boolean; dashed?: boolean; mono?: boolean; accessibilityLabel: string; open?: boolean; choice?: boolean; tag?: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={choice ? {} : { expanded: !!open }} disabled={!onPress} onPress={onPress}
    style={(s: Hover & { focused?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1,
      borderStyle: dashed ? "dashed" : "solid", borderColor: open ? c.accent : dashed ? c.foregroundMuted : c.border, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : c.surface0, alignSelf: "flex-start", maxWidth: "100%", ...focusRing(c, s.focused) })}>
    {lead ?? (icon && <Icon name={icon} size={14} color={c.foregroundMuted} />)}
    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 14 : 13, flexShrink: 1, ...(mono ? { fontFamily: MONO, fontSize: 12 } : {}) }}>{label}</Text>
    {tag && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>{tag}</Text>}
    {onPress && !choice && <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />}
  </Pressable>;
}

/**
 * A project's mark in New (project-rows-wear-paseo-s-icon, invariant 480): Paseo 0.21's icon for the project on
 * `hostId` (the chosen host, else this client's own), else the folder New always drew.
 */
export function ProjectLead({ projectId, name, hostId, c, size = 14 }: { projectId: string | null | undefined; name: string; hostId: string | null; c: Colors; size?: number }) {
  return <ProjectMark project={projectId && hostId ? projectRef(hostId, projectId) : null} name={name} size={size} fallback={<Icon name="Folder" size={size} color={c.foregroundMuted} />} />;
}

/** The ambiguous project's chips: the first CHOICES_SHOWN candidates, then "Other…" when there are more. */
function ProjectChips({ plan, c, compact, onPick, other, hostId }: { plan: DispatchPlan; c: Colors; compact: boolean; onPick: (projectId: string) => void; other: { open: boolean; onPress: () => void }; hostId: string | null }) {
  return <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
    {plan.where.candidates.slice(0, CHOICES_SHOWN).map(p => <Chip key={p.id} c={c} compact={compact} lead={<ProjectLead projectId={p.id} name={p.name} hostId={hostId} c={c} />} choice label={p.name} tag={p.named ? "in your words" : p.lastUsed ? "last used" : undefined} accessibilityLabel={`Start in ${p.name}`} onPress={() => onPick(p.id)} />)}
    {plan.where.candidates.length > CHOICES_SHOWN && <Chip c={c} compact={compact} label="Other…" open={other.open} accessibilityLabel="Another project" onPress={other.onPress} />}
  </View>;
}

/**
 * The phone dock's ask while the project is unknown (D-P2-1): the preview card's question and chips, in thumb reach on
 * the list screen. "Other…" opens the preview, where the full list is.
 */
function ProjectAsk({ plan, c, compact, onPick, onOther, hostId }: { plan: DispatchPlan; c: Colors; compact: boolean; onPick: (projectId: string) => void; onOther: () => void; hostId: string | null }) {
  const { ask } = ambiguousNote(plan.source.team, plan.where.reason, plan.where.saved);
  return <View style={{ gap: 8 }}>
    <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{ask}</Text>
    <ProjectChips plan={plan} c={c} compact={compact} onPick={onPick} other={{ open: false, onPress: onOther }} hostId={hostId} />
  </View>;
}

function EditLine({ value, onDone, c, compact, mono, label }: { value: string; onDone: (next: string | null) => void; c: Colors; compact: boolean; mono?: boolean; label: string }) {
  const [text, setText] = useState(value);
  return <TextField autoFocus value={text} onChangeText={setText} accessibilityLabel={label} onSubmitEditing={() => onDone(text.trim() || null)} onBlur={() => onDone(text.trim() || null)}
    blurOnSubmit selectTextOnFocus
    style={{ minHeight: compact ? 44 : 30, borderWidth: 1, borderColor: c.accent, borderRadius: 6, paddingHorizontal: 8, color: c.foreground, backgroundColor: c.surface0, fontSize: mono ? 12 : compact ? 14 : 13, fontFamily: mono ? MONO : undefined, flex: 1 }} />;
}

/** A grid row of the preview: the label column, then the value and its reason. */
function Field({ label, children, c, compact, reason }: { label: string; children: ReactNode; c: Colors; compact: boolean; reason?: ReactNode }) {
  return <View style={compact ? { gap: 6 } : { flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
    <Text style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 13, width: compact ? undefined : 120, paddingTop: compact ? 0 : 6, fontWeight: compact ? "600" : "400" }}>{label}</Text>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>{children}{!compact && reason}</View>
      {compact && reason}
    </View>
  </View>;
}

// ---------- the preview (right pane on desktop, the second screen on a phone) ----------

/**
 * Where a source came from. Linear is its own mark (as linked items draw it), never the half circle that means
 * In Progress in the list, so a Todo issue's header doesn't read as started.
 */
function KindGlyph({ kind, size = 14, color }: { kind: DispatchPlan["source"]["kind"]; size?: number; color: string }) {
  return kind === "linear" ? <Icon icon={BRAND_ICONS.linear} size={size - 2} color={color} /> : <Icon name={kindIcon(kind)} size={size} color={color} />;
}
/** A source's own icon: work that is only images shows an image, not the text mark. */
const SourceGlyph = ({ source, images, color }: { source: DispatchPlan["source"]; images: number; color: string }) => ourLine(source.body, images) ? <Icon name="Image" size={14} color={color} /> : <KindGlyph kind={source.kind} color={color} />;

type Overrides = { projectId?: string; base?: string; branch?: string; title?: string; workspace?: "worktree" | "local"; agent?: ActionAgent; note?: string };
type Open = null | "project" | "base" | "workspace" | "branch" | "title" | "agent" | "note";

/** `images`: how many pasted images go with the words, so what is sent is on screen before the click. */
function SourceCard({ plan, c, compact, images = 0 }: { plan: DispatchPlan; c: Colors; compact: boolean; images?: number }) {
  const s = plan.source;
  const body = s.kind === "text" ? "" : s.body.replace(/\s+/g, " ").trim();
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 10, padding: compact ? 14 : 14, gap: 6, backgroundColor: c.surface1 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <SourceGlyph source={s} images={images} color={c.foregroundMuted} />
      <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{sourceLine(s, images)}</Text>
      {/* Linear's state is a fact, not an ask: neutral like the team tag (amber is the project card's alone). */}
      {s.state && <View style={{ paddingHorizontal: 6, borderRadius: 4, backgroundColor: c.surface2 }}><Text style={{ color: c.foreground, fontSize: 12 }}>{s.state}</Text></View>}
      {s.team && <View style={{ paddingHorizontal: 6, borderRadius: 4, backgroundColor: c.surface2 }}><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Team {s.team}</Text></View>}
    </View>
    <RichText plain accessibilityRole="header" numberOfLines={3} style={{ color: c.foreground, fontSize: compact ? 16 : 15, lineHeight: compact ? 22 : 21, fontWeight: "600" }}>{s.kind === "text" ? s.body || s.title : s.title}</RichText>
    {!!body && <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{body}</Text>}
    {!s.read && s.kind === "linear" && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Linear couldn't be read: the agent gets the key and link and reads it itself.</Text>}
  </View>;
}

function agentText(plan: DispatchPlan): string {
  const p = plan.agentPick.picked;
  return p?.mode ? `${plan.agent} · ${p.mode}` : plan.agent || `${NEW_OF} default agent`;
}

function Preview({ plan, reply, setReply, overrides, setOverrides, c, compact, busy, catalog, loadCatalog, projects, loadProjects, saveBase, instructions, setInstructions, reopen, img, hostRow, pickProject, projectHost }: {
  /** The host whose projects these are (the chosen host, else this client's): their icons come from it. */
  projectHost: string | null;
  /** Dispatch's Host row (two hosts or more, invariant 505), first above Project. */
  hostRow?: ReactNode;
  /** A project picked from the full list; with a Host row it may be another host's (that host comes with it). */
  pickProject?: (id: string) => void;
  /** The dialog's pasted images: a paste or drop on the note adds them too (shown here on a phone, under the task field on desktop). */
  img: ImageAttachments;
  plan: DispatchPlan; reply: boolean; setReply: (on: boolean) => void; overrides: Overrides; setOverrides: (o: Overrides) => void; c: Colors; compact: boolean; busy: boolean;
  catalog: Catalog | null; loadCatalog: () => void; projects: { id: string; name: string; hint?: string; hostId?: string; projectId?: string }[] | null; loadProjects: () => void; saveBase: (projectId: string, base: string) => void;
  instructions: boolean; setInstructions: (v: boolean) => void; reopen?: "agent" | "base" | null;
}) {
  const [open, setOpen] = useState<Open>(reopen ?? null), tr = useText();
  useEffect(() => { if (reopen === "agent") loadCatalog(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (o: Open) => setOpen(v => v === o ? null : o);
  const set = (o: Overrides) => setOverrides({ ...overrides, ...o });
  const pr = plan.source.kind === "pr";
  const ambiguous = plan.where.how === "ambiguous";
  const { ask: askLine, note: noteLine } = ambiguousNote(plan.source.team, plan.where.reason, plan.where.saved);
  const candidates = (projects ?? plan.where.candidates.map(x => ({ id: x.id, name: x.name }))).map(p => ({ id: p.id, label: p.name, on: p.id === plan.where.projectId, hint: (p as { hint?: string }).hint ?? (plan.where.candidates.find(x => x.id === p.id)?.lastUsed ? "last used" : undefined),
    // Another host's project (a Host row's "other:N") wears that host's icon.
    lead: <ProjectLead projectId={(p as { projectId?: string }).projectId ?? p.id} name={p.name} hostId={(p as { hostId?: string }).hostId ?? projectHost} c={c} /> }));
  const provider = catalog?.providers.find(p => p.id === (overrides.agent?.provider ?? plan.agentPick.picked?.provider));
  // Send as is: the words are in the box above, whole, and nothing goes with them.
  const asIs = plan.action?.id === AS_IS && plan.source.kind === "text";
  return <View style={{ gap: compact ? 16 : 14, opacity: busy ? 0.6 : 1 }} pointerEvents={busy ? "none" : "auto"}>
    <SourceCard plan={plan} c={c} compact={compact} images={img.images.length} />
    {hostRow}
    {plan.existing && <View accessibilityRole="alert" style={{ flexDirection: "row", gap: 10, padding: 12, borderRadius: 8, backgroundColor: c.surface2 }}>
      <Icon name="ExternalLink" size={16} color={c.foreground} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{plan.source.key ?? "This"} already has a workspace: {plan.existing.title}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Open it to carry on there, or start another workspace below.</Text>
      </View>
    </View>}
    {ambiguous ? <View style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: withAlpha(c.statusWarning, 0.5), backgroundColor: tint(c.statusWarning, c) }}>
      <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>{askLine}</Text>
      {!!noteLine && <Text style={{ color: c.foreground, fontSize: 12 }}>{noteLine}</Text>}
      <ProjectChips plan={plan} c={c} compact={compact} onPick={projectId => set({ projectId })} other={{ open: open === "project", onPress: () => { loadProjects(); toggle("project"); } }} hostId={projectHost} />
    </View>
      : <Field c={c} compact={compact} label="Project" reason={<Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{plan.where.how === "words" ? plan.where.reason : plan.where.guess ? "Guess: last used project" : plan.where.saved && plan.source.team ? `Saved for ${plan.source.team} · change it in Settings → ${NEW_WORK}` : plan.where.reason}</Text>}>
        <Chip c={c} compact={compact} lead={<ProjectLead projectId={plan.where.projectId} name={plan.where.projectName ?? ""} hostId={projectHost} c={c} />} label={plan.where.projectName ?? "Pick"} dashed={plan.where.guess} open={open === "project"} accessibilityLabel={`Project: ${plan.where.projectName}. Change`} onPress={() => { loadProjects(); toggle("project"); }} />
      </Field>}
    {open === "project" && <Choices c={c} compact={compact} items={candidates} onPick={id => { if (pickProject) pickProject(id); else set({ projectId: id }); setOpen(null); }} onClose={() => setOpen(null)} />}
    {ambiguous ? <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>From, branch and agent fill in once you pick a project.</Text> : <View style={{ gap: compact ? 16 : 14 }}>
      {plan.base && <Field c={c} compact={compact} label="From" reason={<Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{plan.base.reason}</Text>}>
        {open === "base" ? <EditLine c={c} compact={compact} label="Base branch" value={plan.base.name} onDone={v => { setOpen(null); if (v && v !== plan.base?.name) { set({ base: v }); if (plan.where.projectId) saveBase(plan.where.projectId, v); } }} />
          : <Chip c={c} compact={compact} label={plan.base.name} icon="GitBranch" accessibilityLabel={`Base branch ${plan.base.name}. Change`} onPress={() => toggle("base")} />}
      </Field>}
      {!pr && <Field c={c} compact={compact} label="Workspace">
        <Chip c={c} compact={compact} icon={plan.workspace === "local" ? "Folder" : "GitFork"} label={plan.workspace === "local" ? "Project directory" : "New worktree"} open={open === "workspace"} accessibilityLabel="Workspace. Change" onPress={() => toggle("workspace")} />
      </Field>}
      {open === "workspace" && <Choices c={c} compact={compact} items={[...(plan.takesWorktree !== false || plan.workspace === "worktree" ? [{ id: "worktree" as const, label: "New worktree", hint: "its own branch and folder", on: plan.workspace === "worktree" }] : []), { id: "local" as const, label: "Project directory", hint: "work in the checkout itself", on: plan.workspace === "local" }]} onPick={id => { set({ workspace: id }); setOpen(null); }} />}
      {plan.branch && <Field c={c} compact={compact} label="Branch">
        {open === "branch" ? <EditLine c={c} compact={compact} mono label="Branch" value={plan.branch} onDone={v => { setOpen(null); if (v && v !== plan.branch) set({ branch: v }); }} />
          : <Pressable accessibilityRole="button" accessibilityLabel={`Branch ${plan.branch}. Edit`} onPress={() => toggle("branch")} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30, flexShrink: 1 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontFamily: MONO, fontSize: 12, flexShrink: 1 }}>{plan.branch}</Text><Icon name="Pencil" size={13} color={c.foregroundMuted} />
          </Pressable>}
      </Field>}
      <Field c={c} compact={compact} label="Title">
        {open === "title" ? <EditLine c={c} compact={compact} label="Title" value={plan.title} onDone={v => { setOpen(null); if (v && v !== plan.title) set({ title: v }); }} />
          : <Pressable accessibilityRole="button" accessibilityLabel={`Title ${plan.title}. Edit`} onPress={() => toggle("title")} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30, flexShrink: 1 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 14 : 13, flexShrink: 1 }}>{plan.title}</Text><Icon name="Pencil" size={13} color={c.foregroundMuted} />
          </Pressable>}
      </Field>
      <Field c={c} compact={compact} label="Agent" reason={<Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{plan.agentPick.isDefault ? "Follow-up's default" : "For this one"}</Text>}>
        <Chip c={c} compact={compact} icon="Bot" label={agentText(plan)} open={open === "agent"} accessibilityLabel={`Agent ${agentText(plan)}. Change`} onPress={() => { loadCatalog(); toggle("agent"); }} />
      </Field>
      {open === "agent" && (!catalog ? <AfterDelay><View accessible accessibilityLabel="Loading agents" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{[88, 72, 96].map(w => <Skeleton key={w} width={w} height={compact ? 44 : 32} radius={8} color={skeletonColor(c)} />)}</View></AfterDelay> : <View style={{ gap: 6 }}>
        <Choices c={c} compact={compact} items={catalog.providers.filter(p => p.available).map(p => ({ id: p.id, label: p.label, on: p.id === provider?.id }))} onPick={id => set({ agent: { provider: id } })} />
        {provider && provider.models.length > 0 && <Choices c={c} compact={compact} items={provider.models.map(m => ({ id: m.id, label: m.label, on: m.id === (overrides.agent?.model ?? plan.agentPick.picked?.model) }))} onPick={id => set({ agent: { ...overrides.agent, provider: provider.id, model: id } })} onClose={() => setOpen(null)} />}
        {provider && provider.modes.length > 0 && <Choices c={c} compact={compact} items={provider.modes.map(m => ({ id: m.id, label: m.label, on: m.id === (overrides.agent?.mode ?? plan.agentPick.picked?.mode) }))} onPick={id => { set({ agent: { ...overrides.agent, provider: provider.id, mode: id } }); setOpen(null); }} />}
      </View>)}
      {asIs ? <Text style={{ color: c.foregroundMuted, fontSize: compact ? 14 : 13, paddingVertical: 12 }}>{tr("dispatch.asIs.exactly")}</Text> : <Pressable accessibilityRole="button" accessibilityState={{ expanded: instructions }} accessibilityLabel={instructions ? "Hide instructions" : "Show instructions"} onPress={() => setInstructions(!instructions)}
        style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}>
        <Icon name={instructions ? "ChevronDown" : "ChevronRight"} size={15} color={c.foreground} />
        <Text style={{ color: c.foreground, fontSize: compact ? 14 : 13, fontWeight: "500" }}>{instructions ? "Hide instructions" : "Show instructions"}</Text>
        {!compact && <Text style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>what the agent gets as its first message</Text>}
        {!compact && <Kbd c={c} label={isMac() ? "⌘I" : "Ctrl I"} />}
      </Pressable>}
      {instructions && !asIs && <CopyBlock text={plan.instructions} colors={c} style={{ borderRadius: 8, backgroundColor: c.surface1, borderWidth: 1, borderColor: c.border, gap: 8 }}>{right => <>
        {/* Its own scroll past ~16 lines, so opening it always shows the start and the pane scrolls to it (NewDialog). */}
        <ScrollView style={{ maxHeight: compact ? 320 : 280 }} contentContainerStyle={{ paddingRight: right }} nestedScrollEnabled>
          <Text selectable style={{ color: c.foreground, fontSize: 12, lineHeight: 18, fontFamily: MONO }}>{plan.instructions}</Text>
        </ScrollView>
        <Text style={{ paddingRight: 12, color: c.foregroundMuted, fontSize: 12 }}>Follow-up then adds its usual workspace instructions.</Text>
      </>}</CopyBlock>}
      {open === "note" || overrides.note ? <ImageField model={img} theme={{ colors: c }} compact={compact} row={compact}><DictatedField theme={{ colors: c } as Theme} compact={compact} multiline autoFocus={open === "note"} value={overrides.note ?? ""} onChangeText={note => set({ note })} placeholder="A note for the agent" accessibilityLabel="Note for the agent"
        style={{ minHeight: 64, borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 10, color: c.foreground, backgroundColor: c.surface0, fontSize: 13, textAlignVertical: "top" }} /></ImageField>
        : <Pressable accessibilityRole="button" accessibilityLabel="Add a note for the agent" onPress={() => setOpen("note")} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}>
          <Icon name="Plus" size={15} color={c.foregroundMuted} />
          <Text style={{ color: c.foreground, fontSize: compact ? 14 : 13 }}>Add a note for the agent</Text>
          {!compact && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{asIs ? tr("dispatch.asIs.noteAfter") : "goes after the action's instructions"}</Text>}
        </Pressable>}
      {plan.mayReply && <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}><Text style={{ color: c.foreground, fontSize: compact ? 14 : 13 }}>{tr("dispatch.reply.too")}</Text><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{tr("dispatch.reply.hint")}</Text></View>
        <Switch theme={{ colors: c } as Theme} compact={compact} label="" accessibilityLabel={tr("dispatch.reply.too")} value={reply} onChange={setReply} />
      </View>}
    </View>}
  </View>;
}

// ---------- the host (dispatch-starts-on-the-chosen-host, invariant 505) ----------

/**
 * Dispatch's Host row with two hosts or more: one chip per host Paseo lists, the chosen one ringed and checked. A host
 * that can't take work (offline, no Follow-up) is muted with its reason and never pressed. Beside the chips, why
 * this host (or that a picked project moved it).
 */
function HostRow({ options, chosen, why, moved, onPick, c, compact, tr }: { options: readonly DispatchHostOption[]; chosen: string; why: HostWhy | "picked"; moved: string | null; onPick: (hostId: string) => void; c: Colors; compact: boolean; tr: Tr }) {
  return <Field c={c} compact={compact} label={tr("dispatch.host.label")} reason={<Text testID="follow-up-new-host-why" style={{ color: moved ? c.foreground : c.foregroundMuted, fontSize: 12 }}>{moved ?? hostWhyLine(why, tr)}</Text>}>
    <View testID="follow-up-new-host" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {options.map(o => {
        const on = o.hostId === chosen; const reason = hostReason(o, tr); const tag = hostTag(o, tr); const off = o.state !== "ready";
        return <Pressable key={o.hostId} testID={`follow-up-new-host-${o.hostId}`} accessibilityRole="radio" aria-checked={on} aria-disabled={off} accessibilityState={{ checked: on, disabled: off }} accessibilityLabel={reason ?? tr("dispatch.host.chipLabel", { host: o.label })}
          disabled={off} onPress={() => onPick(o.hostId)}
          style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderStyle: off ? "dashed" : "solid",
            borderColor: on ? c.accent : c.border, backgroundColor: off ? "transparent" : s.pressed ? c.surface2 : s.hovered || on ? c.surface1 : c.surface0, maxWidth: "100%", ...focusRing(c, s.focused) })}>
          <Icon name="Server" size={14} color={off ? c.foregroundMuted : c.foreground} />
          <Text numberOfLines={1} style={{ color: off ? c.foregroundMuted : c.foreground, fontSize: compact ? 14 : 13, fontWeight: on ? "600" : "400", flexShrink: 1 }}>{o.label}</Text>
          {tag && <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, flexShrink: 1 }}>{tag}</Text>}
          {on && <Icon name="Check" size={13} color={c.foreground} />}
        </Pressable>;
      })}
    </View>
  </Field>;
}

// ---------- the list ----------

/** `picked`: the project picked for the selected row in this dialog ("→ web"), which its route line shows at once. */
const wordsRow = (row: { images?: number }) => !row.images ? "Start from your words" : row.images === 1 ? "Start from your image" : "Start from your images";
function ListRow({ row, selected, c, compact, onPress, chevron, picked }: { row: NewRow; selected: boolean; c: Colors; compact: boolean; onPress: () => void; chevron: boolean; picked?: string | null }) {
  const base = (s: Hover): ViewStyle => ({ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: compact ? 12 : 9, paddingHorizontal: compact ? 16 : 12, borderLeftWidth: 2,
    borderLeftColor: selected ? c.foreground : "transparent", backgroundColor: selected ? c.surface2 : s.hovered ? c.surface1 : "transparent", borderRadius: compact ? 0 : 6, minHeight: compact ? 56 : 0 });
  if (row.kind === "search") return <Pressable accessibilityRole="button" accessibilityLabel={`Search all of Linear for ${row.query}`} onPress={onPress} style={base}>
    <Icon name="Search" size={15} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 14 : 13, flex: 1 }}>Search all of Linear for “{row.query}”</Text>
  </Pressable>;
  if (row.kind === "words") return <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${wordsRow(row)}: ${row.title}`} onPress={onPress} style={base}>
    <Icon name={row.images ? "Image" : "Type"} size={15} color={c.foregroundMuted} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 15 : 13 }}>{wordsRow(row)}</Text>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>{row.title}</Text>
    </View>
    {chevron && <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />}
  </Pressable>;
  if (row.kind === "pasted") return <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`Pasted: ${row.title}`} onPress={onPress} style={base}>
    <KindGlyph kind={row.sourceKind} size={15} color={c.foregroundMuted} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: compact ? 15 : 13 }}>{row.title}</Text>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>Pasted</Text>
    </View>
    {chevron && <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />}
  </Pressable>;
  // a-taken-issue-is-not-a-suggestion: the issues a live workspace already has, folded into one quiet last row.
  if (row.kind === "fold") return <Pressable accessibilityRole="button" accessibilityState={{ expanded: row.open, selected }} accessibilityLabel={`${row.title}. ${row.open ? "Hide them" : "Show them"}`} onPress={onPress}
    style={(s: Hover) => ({ ...base(s), alignItems: "center", marginTop: compact ? 0 : 6 })}>
    <Icon name={row.open ? "ChevronDown" : "ChevronRight"} size={15} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: compact ? 14 : 12, flex: 1 }}>{row.title}</Text>
  </Pressable>;
  // D-P3-3: "→ which project?" stays muted like any route; the amber ask is the preview's card, said once.
  const route = selected && picked && !row.taken ? { text: picked, tone: "plain" as const } : row.route;
  const routeColor = route.tone === "open" && !row.taken ? c.foreground : c.foregroundMuted;
  // A taken issue (inside the open fold) is muted: it's somebody's work already, and ↵ opens its workspace.
  const ink = row.taken && !selected ? c.foregroundMuted : c.foreground;
  const meta = [row.state, row.age].filter(Boolean).join(" · ");
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={`${row.key} ${row.title}, ${row.reason ? `${row.reason}, ` : ""}${row.state ? `${row.state}, ` : ""}${row.taken ? `already in ${route.text}` : route.text}`} onPress={onPress} style={base}>
    <View style={{ paddingTop: 2 }}><Icon name={row.icon} size={15} color={c.foregroundMuted} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text numberOfLines={compact ? 2 : 1} style={{ color: ink, fontSize: compact ? 15 : 13 }}><Text style={{ color: c.foregroundMuted }}>{row.key}  </Text>{row.title}</Text>
      {/* A Compass suggestion says why it's on top, as Home's rows do (the reason line with its source). */}
      {!!row.reason && <PriorityLine reason={row.reason} source={{ kind: "compass", label: "Sources" }} c={c} size={12} lines={compact ? 2 : 1} />}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexWrap: "wrap" }}>
        {!!meta && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{meta} · </Text>}
        {route.tone === "open" && <Icon name="ExternalLink" size={12} color={routeColor} />}
        <Text numberOfLines={1} style={{ color: routeColor, fontSize: 12, flexShrink: 1 }}>{route.text}</Text>
        {row.tag && <Text style={{ color: c.foregroundMuted, fontSize: 12 }}> · {row.tag}</Text>}
      </View>
    </View>
    {chevron && <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />}
  </Pressable>;
}

/** Task field heights: a real task fits, and it grows with what's written up to `max`, then scrolls. */
/** What the field takes, under it while empty; the phone's fits one line at 390. */
const FIELD_HINT = { desktop: "A Linear key or link, a GitHub issue or PR, any link, or a sentence", phone: "A Linear key, an issue or PR, a link or a sentence" };
const FIELD_LINES = { desktop: { min: 96, max: 176 }, phone: { min: 88, max: 160 } };
/**
 * The task field, Dispatch's main element (2026-11-25, the developer: "the main text area … should be bigger … centered
 * at the top"): multi-line, wide, growing with the words. Desktop: across the top of the dialog, centred, above the
 * list and the preview. Phones: the top of the list screen. Enter still starts the selected action on desktop (the
 * dialog's key listener); pasted text keeps its lines.
 */
function TaskField({ query, setQuery, img, c, compact }: { query: string; setQuery: (q: string) => void; img: ImageAttachments; c: Colors; compact: boolean }) {
  const tr = useText();
  // The field opens focused (desktop) and says so: an accent border while it has focus.
  const [focused, setFocused] = useState(false);
  const size = compact ? FIELD_LINES.phone : FIELD_LINES.desktop;
  // Grows with the words (client/grow.ts, the one growing-field hook).
  const grow = useGrowHeight(query, { min: size.min, max: size.max, pad: 16 });
  const input = grow.ref;
  return <ImageField model={img} theme={{ colors: c }} compact={compact} attach="inline">
    <View style={{ borderWidth: focused ? 2 : 1, borderColor: focused ? c.accent : c.border, borderRadius: 10, padding: focused ? 0 : 1, backgroundColor: c.surface0 }}>
      <DictatedField theme={{ colors: c } as Theme} compact={compact} ref={input as never} nativeID={NEW_FIELD_ID} value={query} onChangeText={setQuery} autoFocus={!compact} multiline placeholder="Describe the task, or paste a link"
        accessibilityLabel="Task" accessibilityHint={FIELD_HINT.desktop} autoCorrect={false} autoCapitalize="none" blurOnSubmit={false} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onContentSizeChange={grow.onContentSizeChange}
        style={{ height: grow.height, color: c.foreground, fontSize: compact ? 16 : 15, lineHeight: 22, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 4, textAlignVertical: "top", ...(Platform.OS === "web" ? { outlineStyle: "none", ...grow.resizeStyle } as object : {}) }} />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, paddingHorizontal: 6, paddingBottom: 6, minHeight: compact ? 44 : 32 }}>
        <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, paddingLeft: 8 }}>{query ? (compact ? "" : "⇧↵ new line") : FIELD_HINT[compact ? "phone" : "desktop"]}</Text>
        {/* After ⌘V, the field's own paste hint, so the chip never reads as this button's key. */}
        {!compact && !query && <Kbd c={c} label={isMac() ? "⌘V" : "Ctrl V"} />}
        <AttachImageButton model={img} theme={{ colors: c }} compact={compact} />
        {!!query && <Pressable {...hoverTitle(tr("common.clear"))} accessibilityRole="button" accessibilityLabel={tr("common.clear")} onPress={() => setQuery("")} style={{ width: compact ? 44 : 32, height: compact ? 44 : 32, alignItems: "center", justifyContent: "center" }}><Icon name="X" size={14} color={c.foregroundMuted} /></Pressable>}
      </View>
    </View>
  </ImageField>;
}

function SourcesPane({ sources, rows, selected, query, setQuery, onRow, onRefresh, c, compact, error, searching, chevrons, empty, img, field = true, picked, onSetup }: {
  /** Opens setup with the Overseer (New's Linear line); absent while the Overseer is off. */
  onSetup?: () => void;
  /** The selected row's project picked in this dialog, as its route line ("→ web"). */
  picked?: string | null;
  /** False on desktop, where the task field sits across the top of the dialog instead. */
  field?: boolean;
  /** The dialog's pasted images: a paste or drop on the task field adds them; their thumbnails show under it. */
  img: ImageAttachments;
  sources: DispatchSources | null; rows: NewRow[]; selected: string | null; query: string; setQuery: (q: string) => void; onRow: (row: NewRow) => void; onRefresh: () => void; empty: string | null;
  c: Colors; compact: boolean; error: string | null; searching: string | null; chevrons: boolean;
}) {
  const tr = useText();
  const status = sources?.linear.status;
  return <View style={{ flex: 1, minHeight: 0 }}>
    {field && <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 }}><TaskField query={query} setQuery={setQuery} img={img} c={c} compact={compact} /></View>}
    <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: compact ? 16 : 16, paddingVertical: 6, gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 11, fontWeight: "600", letterSpacing: compact ? 0 : 0.5, textTransform: compact ? "none" : "uppercase" }}>{searching ? "Linear" : status === "missing" ? "Start from" : "My issues"}</Text>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, flex: 1 }}>{searching ? `· “${searching}”` : status === "missing" ? "· a link or your words" : "· Linear · in progress and todo"}</Text>
      {status === "ok" && <Pressable {...hoverTitle(tr("dispatch.iconLabel.readAgain"))} accessibilityRole="button" accessibilityLabel={tr("dispatch.iconLabel.readAgain")} hitSlop={8} onPress={onRefresh} style={{ width: compact ? 44 : 28, height: compact ? 44 : 28, alignItems: "center", justifyContent: "center" }}><Icon name="RefreshCw" size={14} color={c.foregroundMuted} /></Pressable>}
    </View>
    {!sources && !error ? <View style={{ padding: 16 }}><Spinner color={c.foregroundMuted} size={14} label="Reading your Linear issues" /></View>
      : <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: compact ? 0 : 8, paddingBottom: 12, gap: compact ? 0 : 2 }} keyboardShouldPersistTaps="handled">
        {(status === "error" || error) && <View accessibilityRole="alert" style={{ margin: compact ? 16 : 8, padding: 12, borderRadius: 8, backgroundColor: tint(c.statusWarning, c), gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>Couldn't read Linear</Text>
          <Text style={{ color: c.foreground, fontSize: 12 }}>{error ?? (sources?.linear.status === "error" ? sources.linear.error : "")} Paste a key or link to start from it anyway.</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr("dispatch.iconLabel.readAgain")} onPress={onRefresh} style={(s: Hover & { focused?: boolean }) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 32, minWidth: 44, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: s.hovered ? c.surface1 : c.surface0, ...focusRing(c, s.focused) })}>
            <Icon name="RefreshCw" size={14} color={c.foreground} /><Text style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>Retry</Text>
          </Pressable>
        </View>}
        {status === "missing" && !query && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
          <Text style={{ color: c.foreground, fontSize: 13 }}>Start from a link or your words: paste a GitHub issue or PR link, or describe the task.</Text>
          {/* New's Linear line opens setup: the Overseer connects Linear (setup by conversation). */}
          {onSetup ? <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Connect Linear to see your issues here. <Text accessibilityRole="link" onPress={onSetup} style={{ color: c.foreground, textDecorationLine: "underline" }}>Set it up with the Assistant</Text></Text>
            : <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Connect Linear to see your issues here: add it in Claude Code (or claude.ai's connectors), then turn it on in Settings → Connections.</Text>}
        </View>}
        {!!empty && <Text style={{ color: c.foreground, fontSize: 13, paddingHorizontal: compact ? 16 : 12, paddingTop: 4, paddingBottom: 8 }}>{empty}</Text>}
        {rows.map((row, i) => <View key={row.id} style={compact && i ? { borderTopWidth: 1, borderTopColor: c.border, marginHorizontal: 16 } : undefined}>
          <View style={compact && i ? { marginHorizontal: -16 } : undefined}><ListRow row={row} selected={row.id === selected} c={c} compact={compact} chevron={chevrons} picked={picked} onPress={() => onRow(row)} /></View>
        </View>)}
        {status === "ok" && !rows.length && !query && <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 16, paddingVertical: 8 }}>No issues in progress or todo. Describe the task, or paste a link.</Text>}
        {!!sources?.recent.length && !query && <View style={{ paddingHorizontal: compact ? 16 : 8, paddingTop: 14, gap: 4 }}>
          <Text style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 11, fontWeight: "600", letterSpacing: compact ? 0 : 0.5, textTransform: compact ? "none" : "uppercase" }}>Started from here</Text>
          {sources.recent.map(r => <Text key={r.id} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>{r.title} · {r.actionName} · {r.state === "created" ? "started" : r.state}</Text>)}
        </View>}
      </ScrollView>}
  </View>;
}

/**
 * The fold selected (a-taken-issue-is-not-a-suggestion): what it holds and what ↵ does, never a blank pane. Each taken
 * issue names the workspace that has it; picking one there shows Open it.
 */
function TakenPane({ row, rows, c }: { row: Extract<NewRow, { kind: "fold" }>; rows: NewRow[]; c: Colors }) {
  return <View style={{ padding: 24, gap: 10 }}>
    <Text style={{ color: c.foreground, fontSize: 14, fontWeight: "600" }}>{row.title}</Text>
    <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>They're already being worked on, so {NEW_NAME} doesn't suggest them. Pick one to open its workspace.</Text>
    {row.open && <View style={{ gap: 4 }}>{rows.filter((r): r is Extract<NewRow, { kind: "issue" }> => r.kind === "issue" && r.taken).map(r =>
      <Text key={r.id} numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}><Text style={{ color: c.foreground }}>{r.key}</Text>  {r.route.text}</Text>)}</View>}
    {Platform.OS === "web" && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Kbd c={c} label="↵" /><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{row.open ? "hides them" : "shows them"}</Text></View>}
  </View>;
}

// ---------- the dialog ----------

type DomKey = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; isComposing?: boolean; target: unknown; preventDefault(): void; stopPropagation(): void };
type Phase = { kind: "edit" } | { kind: "sending" };

type Shown = { source: string; rowId: string | null; plan: DispatchPlan } | null;
/** The preview for the selected row: its own, or while its words change, the last one it had. */
export function steadyPlan(shown: Shown, source: string | null, rowId: string | null): DispatchPlan | null {
  if (!source || !shown) return null;
  return shown.source === source || (rowId !== null && shown.rowId === rowId) ? shown.plan : null;
}
/** A preview answer that says what's already on screen keeps the old object, so nothing below it re-renders. */
export function samePlan(prev: Shown, source: string, rowId: string | null, plan: DispatchPlan): Shown {
  if (prev && prev.rowId === rowId && JSON.stringify(prev.plan) === JSON.stringify(plan)) return prev.source === source ? prev : { ...prev, source };
  return { source, rowId, plan };
}
/** The action a chord runs on this bar: ⌥↵ the second, ⌥⇧↵ the third (the first under More, or the second beside Open it). */
export function barKeyAction(bar: ReturnType<typeof actionBar>, k: "second" | "third" | string): string | null {
  if (bar.disabled || (k !== "second" && k !== "third")) return null;
  const want = k === "second" ? "⌥↵" : "⌥⇧↵";
  const all = bar.kind === "existing" ? [...bar.others, ...bar.more] : [bar.primary, bar.second, ...bar.more];
  return all.find(b => b?.key === want)?.id ?? null;
}
type Call = <I, O>(contract: unknown, input: I) => Promise<O>;
const callOf = (rpc: FleetCopy["rpc"]) => rpc as unknown as Call;
export function NewDialog({ request, theme, layout, navigation, onClose, openSettings, fleet = null }: { request: NewRequest; theme: Theme; layout: PluginHostProps["layout"]; navigation?: { openWorkspace(i: { workspaceId: string; serverId?: string }): void }; onClose: () => void; openSettings?: () => void; fleet?: FleetSources | null }) {
  const c = theme.colors; const compact = layout.compact;
  const tr = useText();
  // dispatch-starts-on-the-chosen-host (invariant 505): with two hosts or more, a Host row, and every read and the
  // dispatch itself go through the chosen host's copy, so the record, the toast and Undo live with the workspace.
  const hostCopies = useMemo(() => (fleet?.copies ?? []).filter(x => x.hostId), [fleet]);
  const multi = !!fleet && showHostRow(hostCopies);
  const hostOptions = useMemo(() => (multi ? dispatchHostOptions(fleet!.hosts, hostCopies) : []), [multi, fleet, hostCopies]);
  const readyCopies = hostCopies.filter(x => hostOptions.some(o => o.hostId === x.hostId && o.state === "ready"));
  const here = fleet?.lead.hostId ?? "";
  const [host, setHost] = useState<{ hostId: string; why: HostWhy | "picked" } | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const target = multi && host ? hostCopies.find(x => x.hostId === host.hostId) ?? null : null;
  const hostLabel = (id: string) => hostOptions.find(o => o.hostId === id)?.label ?? id;
  // The chosen copy's client, or null for this copy's own (one host, or this host chosen).
  const viaRef = useRef<FleetCopy["rpc"] | null>(null);
  viaRef.current = target && target !== fleet?.lead ? target.rpc : null;
  // The default needs every host's last dispatch; nothing is previewed until it is known (one host: at once).
  const [hostSettled, setHostSettled] = useState(!multi);
  useEffect(() => {
    if (!multi) return;
    let done = false;
    const settle = (last: string | null) => {
      if (done) return; done = true;
      // Counted when the default is decided, not at mount: a copy's live list may still be loading then (it read 0).
      const tracked = Object.fromEntries(hostCopies.map(x => [x.hostId, x.sources.live.all().length]));
      const d = defaultDispatchHost(hostOptions, { asked: request.hostId, last, tracked, here });
      setHost(h => h ?? (d ? { hostId: d.hostId, why: d.why } : null)); setHostSettled(true);
    };
    const wait = setTimeout(() => settle(null), 1500);
    void Promise.all(readyCopies.map(x => callOf(x.rpc)<object, { records: DispatchRecord[] }>(dispatchRecordsRpc, {}).then(o => ({ hostId: x.hostId, records: o.records }), () => ({ hostId: x.hostId, records: [] }))))
      .then(all => settle(lastDispatchHost(all)));
    return () => { clearTimeout(wait); done = true; };
  }, [multi]); // eslint-disable-line react-hooks/exhaustive-deps
  // The callers, kept in a ref: effects below must not re-run (and re-read) because a host hands out new functions.
  const calls = { readSources: useRpc(dispatchSourcesRpc), readPreview: useRpc(dispatchPreviewRpc), send: useRpc(dispatchRpc), readRecords: useRpc(dispatchRecordsRpc),
    undoRpc: useRpc(dispatchUndoRpc), readSettings: useRpc(dispatchSettingsRpc), writeSettings: useRpc(setDispatchSettingsRpc), readAgents: useRpc(agentSettingsRpc) };
  const rpcs = useRef(calls); rpcs.current = calls;
  /** `local`, or the same RPC through `rpc` (the chosen host's copy) when there is one. */
  const via = <I, O>(contract: unknown, local: (i: I) => Promise<O>, rpc: FleetCopy["rpc"] | null = viaRef.current) => (i: I): Promise<O> => (rpc ? callOf(rpc)<I, O>(contract, i) : local(i));
  // My issues are one list for every host: the Assistant's host's (it runs the Linear queue), whichever host is chosen.
  const readSources = (i: Parameters<typeof calls.readSources>[0]) => via(dispatchSourcesRpc, rpcs.current.readSources, multi ? assistantRpc() : null)(i);
  const readPreview = (i: Parameters<typeof calls.readPreview>[0]) => via(dispatchPreviewRpc, rpcs.current.readPreview)(i);
  const send = (i: Parameters<typeof calls.send>[0]) => via(dispatchRpc, rpcs.current.send)(i);
  const readSettings = (i: Parameters<typeof calls.readSettings>[0]) => via(dispatchSettingsRpc, rpcs.current.readSettings)(i);
  const writeSettings = (i: Parameters<typeof calls.writeSettings>[0]) => via(setDispatchSettingsRpc, rpcs.current.writeSettings)(i);
  const readAgents = (i: Parameters<typeof calls.readAgents>[0]) => via(agentSettingsRpc, rpcs.current.readAgents)(i);
  const [sources, setSources] = useState<DispatchSources | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  // The words typed survive a view rebuild; a request bringing its own source (a pasted link) starts from that source.
  const [query, setQuery] = useKept(`dispatch:query:${request.source ?? ""}`, request.source ?? "");
  const [searched, setSearched] = useState<{ query: string; sources: DispatchSources } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Overrides>(request.note ? { note: request.note } : {});
  // Off whenever the form opens or moves to other work: the note never sets it.
  const [reply, setReply] = useState(false);
  const [planFor, setPlanFor] = useState<{ source: string; rowId: string | null; plan: DispatchPlan } | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "edit" });
  const [instructions, setInstructions] = useState(false);
  // After a failure's remedy (its toast's Change agent / Change base), the preview opens with that field's choices showing.
  const [reopen, setReopen] = useState<"agent" | "base" | null>(request.reopen ?? null);
  // Opening the instructions brings them into view: they sit near the end of the preview, below the fold.
  const pane = useRef<{ scrollToEnd?(o: { animated: boolean }): void } | null>(null);
  useEffect(() => { if (!instructions) return; const t = setTimeout(() => pane.current?.scrollToEnd?.({ animated: true }), 60); return () => clearTimeout(t); }, [instructions]);
  const [more, setMore] = useState(false);
  const [screen, setScreen] = useState<"list" | "preview">("list");
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const now = useNow(15_000);

  const load = (fresh = false) => {
    setListError(null);
    readSources(fresh ? { fresh: true } : {}).then(s => setSources(s as DispatchSources)).catch(e => setListError(errorText(e)));
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = searched && searched.query === query.trim() ? searched.sources : sources;
  const [foldOpen, setFoldOpen] = useState(false);
  // Images on the task field, not the note's: those go with whatever row is picked.
  const [taskImages, setTaskImages] = useState(0);
  const { rows, selected: preselected, empty } = useMemo(() => newRows(shown, query, now, foldOpen, taskImages), [shown, query, now, foldOpen, taskImages]);
  const selected = picked && rows.some(r => r.id === picked) ? picked : preselected;
  const row = rows.find(r => r.id === selected) ?? null;
  const source = rowSource(row);
  // Work that is only images is titled by when they were added; a title typed here wins.
  const [imagesAt, setImagesAt] = useState(0);
  const imageNames = row?.kind === "words" && row.images && imagesAt ? { title: imageTitle(row.images, imagesAt) } : {};
  // A new row starts from its own defaults: the overrides belonged to the last one. Typing more words is the same row
  // (the preview stays steady), so a picked project, agent or note survives the next keystroke.
  const rowId = row?.id ?? null;
  // The first row to arrive is the one a remedy reopened on, so its field stays open; a move to another row resets.
  const firstRow = useRef<string | null>(null);
  useEffect(() => {
    if (rowId === null) return;
    if (firstRow.current === null) { firstRow.current = rowId; return; }
    setOverrides({}); setMore(false); setReopen(null);
  }, [rowId]);
  // Whatever else stays while they type: this one was allowed for that very pull request, and a pasted one keeps its row.
  useEffect(() => { setReply(false); }, [source]);
  useEffect(() => { setPicked(null); }, [query]);

  // One preview per selection or change, the newest winning.
  const seq = useRef(0);
  useEffect(() => {
    if (!source || !hostSettled) return;
    const n = ++seq.current;
    const t = setTimeout(() => {
      readPreview({ source, ...imageNames, ...overrides, note: overrides.note || undefined }).then(p => { if (n === seq.current) { setPlanFor(prev => samePlan(prev, source, rowId, p as DispatchPlan)); setPlanError(null); } })
        .catch(e => { if (n === seq.current) setPlanError(errorText(e)); });
    }, planFor?.source === source || planFor?.rowId === rowId ? 150 : 0);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, imageNames.title, JSON.stringify(overrides), host?.hostId, hostSettled]);
  // The preview on screen is the selected row's: another row's shows nothing until its own arrives, and the same row
  // keeps its last preview while the next one loads (typing never blanks it, preview-stays-while-typing).
  const planNow = steadyPlan(planFor, source, rowId);
  // A project picked here shows on the selected row at once, not only in the preview (the list's routes are the server's).
  const pickedRoute = overrides.projectId && planNow?.where.projectName ? `→ ${planNow.where.projectName}` : null;
  // Pasted images (every-agent-field-takes-images), one model for the task field and the note: they go with the new
  // agent's first message. Who takes them is the agent this dispatch starts (the Agent chip, else the action's).
  const imageProvider = overrides.agent?.provider ?? planNow?.agentPick.picked?.provider ?? null;
  const img = useImageAttachments({ target: imageProvider ? { kind: "provider", provider: imageProvider } : null });

  const onTask = useRef(false);
  const taskImg = useMemo<ImageAttachments>(() => ({ ...img, add: incoming => { onTask.current = true; setImagesAt(Date.now()); return img.add(incoming); } }), [img]);
  useEffect(() => { if (!img.images.length) onTask.current = false; setTaskImages(onTask.current ? img.images.length : 0); }, [img.images.length]);

  const search = () => {
    const q = query.trim(); if (!q) return;
    readSources({ query: q }).then(s => { setSearched({ query: q, sources: s as DispatchSources }); }).catch(e => setListError(errorText(e)));
  };
  const start = async (actionId: string) => {
    if (!source || phase.kind !== "edit") return;
    setPhase({ kind: "sending" }); setMore(false);
    try {
      const images = img.uploads();
      // the-words-name-the-project: a project guessed from the words starts where the preview showed it, even if the
      // words moved on in the 150 ms before the next preview.
      const shownGuess = planNow?.where.how === "words" && !overrides.projectId && planNow.where.projectId ? { projectId: planNow.where.projectId } : {};
      // The toast reads and undoes on the host the dispatch went to, whatever the dialog shows after it closes.
      const sentVia = viaRef.current; const sentHost = target && target !== fleet?.lead ? target.hostId : null;
      // Words this window filled in (a row's Send to an agent, a link) aren't theirs until they change them. Another host's copy may be too old to take the field.
      const typed = sentVia ? [] : [...row?.kind === "words" && !row.images && query !== (request.source ?? "") ? ["words" as const] : [], ...overrides.note && overrides.note !== request.note ? ["note" as const] : []];
      const out = await send({ ...(typed.length ? { typed } : {}), source, actionId, ...shownGuess, ...imageNames, ...overrides, note: overrides.note || undefined, ...(images ? { images } : {}), ...(reply && planNow?.mayReply ? { reply: true } : {}) }) as { dispatchId: string; record: DispatchRecord; replyAsks?: true };
      if (out.replyAsks) pushToast("info", textNow()("dispatch.reply.asks"));
      // dispatch-is-quick: accepted is enough. The sheet closes now and a toast follows the dispatch to the end.
      img.clear(); setQuery(request.source ?? "");
      followDispatch(out.record, {
        read: () => via(dispatchRecordsRpc, rpcs.current.readRecords, sentVia)({}) as Promise<{ records: DispatchRecord[] }>,
        undo: dispatchId => via(dispatchUndoRpc, rpcs.current.undoRpc, sentVia)({ dispatchId }) as Promise<DispatchRecord>,
        openWorkspace: navigation ? workspaceId => navigation.openWorkspace({ workspaceId, ...(sentHost ? { serverId: sentHost } : {}) }) : undefined,
        retry: (r, field) => openNew({ source: retryOf(r), reopen: field, ...(host ? { hostId: host.hostId } : {}) }),
      });
      onClose();
    } catch (e) { setPhase({ kind: "edit" }); setPlanError(errorText(e)); }
  };
  const openWorkspace = (workspaceId: string) => { navigation?.openWorkspace({ workspaceId, ...(target && target !== fleet?.lead ? { serverId: target.hostId } : {}) }); onClose(); };
  const overseerOn = useFeatureOn("overseer");
  const { start: startSetup } = useStartSetup();
  const setupLinear = overseerOn ? () => { onClose(); void startSetup(); } : undefined;
  // An agent that can't take the pasted images: the actions wait, and the field says why (before Start, never after).
  const plainBar = actionBar(planNow);
  const held = img.blocked ?? (img.reading ? STILL_READING : null);
  const bar = held && plainBar.kind === "actions" ? { ...plainBar, disabled: held } : plainBar;
  const busy = phase.kind !== "edit";
  // Say it once: while the project is asked (the preview's card, or the phone's dock), the bar adds no "Pick a project first".
  const asking = planNow?.where.how === "ambiguous";

  // Desktop keys: one capture listener while the dialog is open (web).
  // The listener is bound once, so it reaches this render's actions through the ref: a captured start would send the
  // source and choices on screen when the dialog opened.
  const live = useRef({ rows, selected, bar, row, busy, start, search, openWorkspace });
  live.current = { rows, selected, bar, row, busy, start, search, openWorkspace };
  useEffect(() => {
    if (Platform.OS !== "web" || compact) return;
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: DomKey) => void, cap: boolean): void; removeEventListener(t: string, f: (e: DomKey) => void, cap: boolean): void } }).document;
    if (!doc) return;
    const onKey = (e: DomKey) => {
      const at = e.target as Parameters<typeof keyTarget>[0];
      const k = newKey(e, isMac(), { ...keyTarget(at), list: inPickSearch(at) });
      if (!k) return;
      const s = live.current;
      if (k === "close") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (s.busy) { if (k === "primary" || k === "second" || k === "third") { e.preventDefault(); e.stopPropagation(); } return; }
      e.preventDefault(); e.stopPropagation();
      if (k === "down" || k === "up") setPicked(moveSelection(s.rows, s.selected, k === "down" ? 1 : -1));
      else if (k === "instructions") setInstructions(v => !v);
      else if (k === "primary" && s.row?.kind === "search") s.search();
      else if (k === "primary" && s.row?.kind === "fold") setFoldOpen(v => !v);
      else if (k === "primary") { if (s.bar.kind === "existing") s.openWorkspace(s.bar.workspaceId); else if (s.bar.primary && !s.bar.disabled) void s.start(s.bar.primary.id); }
      else { const id = barKeyAction(s.bar, k); if (id) void s.start(id); }
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);

  const loadCatalog = () => { if (!catalog) readAgents({ catalog: true }).then(v => setCatalog(v.catalog)).catch(() => setCatalog({ providers: [], error: null, fetchedAt: null })); };
  type Projects = { id: string; name: string }[];
  const projectsOf = (rpc: FleetCopy["rpc"]) => callOf(rpc)<object, { projects: Projects }>(dispatchSettingsRpc, {}).then(v => v.projects, () => [] as Projects);
  // With a Host row, every ready host's projects: one only another host has is offered too, and picking it moves the host.
  const [byHost, setByHost] = useState<{ hostId: string; projects: Projects }[] | null>(null);
  const loadProjects = () => {
    if (multi) { if (!byHost) void Promise.all(readyCopies.map(x => projectsOf(x.rpc).then(projects => ({ hostId: x.hostId, projects })))).then(setByHost); return; }
    if (!projects) readSettings({}).then(v => setProjects((v as { projects: Projects }).projects)).catch(() => undefined);
  };
  const choices = multi && byHost && host ? projectChoices(host.hostId, byHost) : null;
  const shownProjects = choices ? choices.map((p, i) => p.hostId === host!.hostId ? { id: p.id, name: p.name } : { id: `other:${i}`, name: p.name, hint: tr("dispatch.host.on", { host: hostLabel(p.hostId) }), hostId: p.hostId, projectId: p.id }) : projects;
  const projectHost = host?.hostId ?? notedHost();
  /** Moves Dispatch to another host: the developer's words stay, the project carries by name, the old host's base and agent go. */
  const switchHost = async (hostId: string, pick?: { id: string; name: string }) => {
    if (!host || hostId === host.hostId) return;
    const copy = hostCopies.find(x => x.hostId === hostId);
    if (!copy) return;
    const from = planNow?.where.projectId && planNow.where.projectName ? [{ id: planNow.where.projectId, name: planNow.where.projectName }] : [];
    const to = pick ? [] : byHost?.find(h => h.hostId === hostId)?.projects ?? (overrides.projectId ? await projectsOf(copy.rpc) : []);
    const next = pick ? { ...carryOverrides(overrides, [], []), projectId: pick.id } : carryOverrides(overrides, from, to);
    setHost({ hostId, why: "picked" }); setMoved(pick ? tr("dispatch.host.moved", { project: pick.name, host: hostLabel(hostId) }) : null);
    setCatalog(null); setPlanFor(null); setOverrides(next);
  };
  const pickProject = choices ? (id: string) => {
    const m = /^other:(\d+)$/.exec(id);
    const p = m ? choices[Number(m[1])] : null;
    if (p) void switchHost(p.hostId, { id: p.id, name: p.name }); else { setMoved(null); setOverrides({ ...overrides, projectId: id }); }
  } : undefined;
  const hostRow = multi && host ? <HostRow options={hostOptions} chosen={host.hostId} why={host.why} moved={moved} onPick={id => { void switchHost(id); }} c={c} compact={compact} tr={tr} /> : undefined;
  const saveBase = (projectId: string, base: string) => { void writeSettings({ bases: { [projectId]: base } }).catch(() => undefined); };

  const onRow = (r: NewRow) => {
    if (r.kind === "search") { search(); return; }
    if (r.kind === "fold") { setFoldOpen(v => !v); setPicked(r.id); return; }
    setPicked(r.id);
    if (compact) setScreen("preview");
  };

  const right = planNow ? <Preview plan={planNow} reply={reply} setReply={setReply} overrides={overrides} setOverrides={setOverrides} c={c} compact={compact} busy={busy} catalog={catalog} loadCatalog={loadCatalog} projects={shownProjects} loadProjects={loadProjects} saveBase={saveBase} instructions={instructions} setInstructions={setInstructions} reopen={reopen} img={img} hostRow={hostRow} pickProject={pickProject} projectHost={projectHost} />
    : source ? <View style={{ padding: 16 }}><Spinner color={c.foregroundMuted} size={14} label="Reading the source" /></View>
    : row?.kind === "fold" ? <TakenPane row={row} rows={rows} c={c} />
    : <View style={{ padding: 24, gap: 6 }}>
      <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Pick an issue or write the task above. What will start shows here first: the project, branch, agent and the agent's first message.</Text>
    </View>;
  const errorLine = planError && <Text accessibilityRole="alert" style={{ color: c.statusDanger, fontSize: 12 }}>{planError}</Text>;

  if (compact) {
    const onPreview = screen === "preview";
    const askInDock = !onPreview && planNow?.where.how === "ambiguous";
    return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      {/* Paseo's own header (with its back) sits above: this row is slim, and its one back arrow only ever means
          "back to the list" (the preview screen); × closes New. */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: onPreview ? 6 : 16, paddingRight: 6, minHeight: 48, borderBottomWidth: 1, borderBottomColor: c.border }}>
        {onPreview && <Pressable {...hoverTitle(tr("dispatch.iconLabel.backToList"))} accessibilityRole="button" accessibilityLabel={tr("dispatch.iconLabel.backToList")} onPress={() => setScreen("list")} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Icon name="ChevronLeft" size={22} color={c.foreground} />
        </Pressable>}
        <Text accessibilityRole="header" numberOfLines={1} style={{ color: c.foreground, fontSize: 16, fontWeight: "600", flex: 1 }}>{onPreview && planNow?.source.key ? planNow.source.key : NEW_NAME}</Text>
        {/* D-P3-6: named as on desktop ("Actions"), never a bare gear. */}
        {openSettings && <Pressable accessibilityRole="button" accessibilityLabel={`${NEW_OF} actions in Settings`} onPress={openSettings} style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 44, paddingHorizontal: 10 }}>
          <Icon name="Settings" size={18} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 14 }}>Actions</Text>
        </Pressable>}
        <Pressable {...hoverTitle(tr("dispatch.iconLabel.close", { name: NEW_NAME }))} accessibilityRole="button" accessibilityLabel={tr("dispatch.iconLabel.close", { name: NEW_NAME })} onPress={onClose} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}><Icon name="X" size={20} color={c.foreground} /></Pressable>
      </View>
      {onPreview ? <ScrollView ref={pane as never} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">{right}{errorLine}</ScrollView>
        : <SourcesPane onSetup={setupLinear} sources={shown} rows={rows} selected={selected} query={query} setQuery={setQuery} onRow={onRow} onRefresh={() => load(true)} c={c} compact error={listError} searching={searched && searched.query === query.trim() ? searched.query : null} chevrons empty={empty} img={taskImg} picked={pickedRoute} />}
      {(planNow || planError) && <View style={{ borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface1, padding: 16, ...bottomInset(true, 4), gap: 8 }}>
        <>
          {/* D-P2-1: "Pick a project first" never shows without a way to pick one. On the list screen the preview's
              project chips aren't on screen, so the dock asks itself: the question, then the same chips. */}
          {planNow && askInDock ? <ProjectAsk plan={planNow} c={c} compact onPick={projectId => setOverrides({ ...overrides, projectId })} onOther={() => setScreen("preview")} hostId={projectHost} />
            : planNow && <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <SourceGlyph source={planNow.source} images={img.images.length} color={c.foregroundMuted} />
            <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 13, flex: 1 }}>{[targetLine(planNow, host && multi ? tr("dispatch.host.on", { host: hostLabel(host.hostId) }) : null), img.images.length && !ourLine(planNow.source.body, img.images.length) ? imagesWord(img.images.length) : ""].filter(Boolean).join(" · ")}</Text>
          </View>}
          {!onPreview && errorLine}
          {planNow ? <ActionRow bar={bar} c={c} compact reason={!asking} onAction={id => void start(id)} onOpen={openWorkspace} more={more} setMore={setMore} /> : null}
        </>
      </View>}
    </View>;
  }

  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 20, paddingRight: 10, height: 52, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 16, fontWeight: "600", flex: 1 }}>{NEW_NAME}</Text>
      {openSettings && <Pressable accessibilityRole="button" accessibilityLabel={`${NEW_OF} actions in Settings`} onPress={openSettings} style={(s: Hover) => ({ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 32, borderRadius: 6, backgroundColor: s.hovered ? c.surface1 : "transparent" })}>
        <Icon name="Settings" size={15} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 13 }}>Actions</Text>
      </Pressable>}
      <Pressable {...hoverTitle(tr("dispatch.iconLabel.close", { name: NEW_NAME }))} accessibilityRole="button" accessibilityLabel={tr("dispatch.iconLabel.close", { name: NEW_NAME })} onPress={onClose} style={(s: Hover) => ({ width: 32, height: 32, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: s.hovered ? c.surface1 : "transparent" })}>
        <Icon name="X" size={17} color={c.foregroundMuted} />
      </Pressable>
    </View>
    {/* D-P3-8: the field spans the dialog on the list's and the bar's 16px edge, not a centred island over them. */}
    <View style={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 16, borderBottomWidth: 1, borderBottomColor: c.border, opacity: busy ? 0.55 : 1 }} pointerEvents={busy ? "none" : "auto"}>
      <TaskField query={query} setQuery={setQuery} img={taskImg} c={c} compact={false} />
    </View>
    <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
      <View style={{ width: 360, borderRightWidth: 1, borderRightColor: c.border, opacity: busy ? 0.55 : 1 }} pointerEvents={busy ? "none" : "auto"}>
        <SourcesPane onSetup={setupLinear} field={false} sources={shown} rows={rows} selected={selected} query={query} setQuery={setQuery} onRow={onRow} onRefresh={() => load(true)} c={c} compact={false} error={listError} searching={searched && searched.query === query.trim() ? searched.query : null} chevrons={false} empty={empty} img={taskImg} picked={pickedRoute} />
      </View>
      <ScrollView ref={pane as never} style={{ flex: 1 }} contentContainerStyle={{ padding: 20, gap: 12 }} keyboardShouldPersistTaps="handled">{right}{errorLine}</ScrollView>
    </View>
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.border }}>
      <View style={{ flex: 1 }}>{planNow ? <ActionRow bar={bar} c={c} compact={false} reason={!asking} onAction={id => void start(id)} onOpen={openWorkspace} more={more} setMore={setMore} /> : null}</View>
      {Platform.OS === "web" && <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingBottom: 8 }}>
        <Kbd c={c} label="↑" /><Kbd c={c} label="↓" /><Text style={{ color: c.foregroundMuted, fontSize: 12, marginRight: 8 }}>move</Text>
        <Kbd c={c} label="esc" /><Text style={{ color: c.foregroundMuted, fontSize: 12 }}>close</Text>
      </View>}
    </View>
  </View>;
}

/**
 * Mount on Home: the host on screen shows New while it's open (pickNewHost). Desktop web: a dialog over everything (FullWindow, one
 * scrim across Paseo's sidebar too). Phones: a full screen over Home.
 */
export function NewHost({ theme, layout, navigation, openSettings, fleet = null }: { theme: Theme; layout: PluginHostProps["layout"]; navigation?: { openWorkspace(i: { workspaceId: string; serverId?: string }): void }; openSettings?: () => void; fleet?: FleetSources | null }) {
  const { request, probe: anchor } = slot.useHost();
  const win = useWindowDimensions();
  const inset = useTopInset();
  if (!request) return anchor;
  const c = theme.colors;
  const dialog = <NewDialog key={request.token} request={request} theme={theme} layout={layout} navigation={navigation} fleet={fleet} onClose={closeNew} openSettings={openSettings && (() => { closeNew(); openSettings(); })} />;
  if (layout.compact) return <>{anchor}<View role="dialog" aria-modal aria-label={NEW_NAME} style={{ ...FILL, zIndex: 50, backgroundColor: c.surface0 }}>{dialog}</View></>;
  const width = Math.min(1060, win.width - 64), height = Math.min(796, win.height - inset - 64);
  return <>{anchor}<FullWindow onClose={closeNew}><View role="dialog" aria-modal aria-label={NEW_NAME} style={{ ...FILL, paddingTop: inset, alignItems: "center", justifyContent: "center" }}>
    <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={closeNew} style={{ ...FILL, backgroundColor: "rgba(0,0,0,0.42)" }} />
    <View style={{ width, height, borderRadius: 12, overflow: "hidden", backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, boxShadow: "0px 24px 64px rgba(0,0,0,0.28)" } as ViewStyle}>{dialog}</View>
  </View></FullWindow></>;
}

// ---------- Home's row for recent dispatches ----------

/**
 * Home's strip of New's dispatches (from the home feed: no reads of its own): in progress, failed in the last hour, or
 * still undoable. A dispatch that finishes while New is closed says so in a toast with Undo.
 */
export function DispatchRows({ records, theme, compact, navigation, chat }: { records: DispatchRecord[]; theme: Theme; compact: boolean; /** The one start a chat's card is about: it stays, says no toast of its own, and reads again after Undo. */ chat?: () => void; navigation?: { openWorkspace(i: { workspaceId: string }): void } }) {
  const c = theme.colors;
  const now = useNow(15_000);
  const undoCall = useRpc(dispatchUndoRpc);
  const undoRef = useRef(undoCall); undoRef.current = undoCall;
  const shown = chat ? records : homeRecords(records, now);
  const seen = useRef(new Map<string, string>());
  const undo = useCallback(async (r: DispatchRecord) => {
    try { await undoRef.current({ dispatchId: r.id }); pushToast("success", `Undone: ${r.title}`); } catch (e) { pushToast("error", errorText(e)); }
    chat?.();
  }, [chat]);
  useEffect(() => {
    if (chat) return;
    for (const r of records) {
      const before = seen.current.get(r.id);
      seen.current.set(r.id, r.state);
      // A dispatch its own toast follows (client/dispatch-toast.ts) is said there once, not here again.
      if (isFollowed(r.id)) continue;
      if (before && before !== r.state && r.state === "created" && !newIsOpen()) pushToast("success", `Started ${r.title}`, recordLine(r, Date.now()).undo ? [{ label: "Undo", onPress: () => void undo(r) }] : [], { durationMs: 10_000 });
      if (before && before !== r.state && r.state === "failed" && !newIsOpen()) pushToast("warning", `${r.title} didn't start: ${r.error ?? ""}`);
    }
  }, [records, undo, chat]);
  if (!shown.length) return null;
  return <View style={{ gap: 2, paddingHorizontal: chat ? 0 : 16 }}>
    {shown.map(r => {
      const l = recordLine(r, now);
      const color = l.tone === "failed" ? c.statusWarning : l.tone === "done" ? c.statusSuccess : c.foregroundMuted;
      // A failed one reopens New on its source (the reason is the second line); a started one opens its workspace.
      const again = l.tone === "failed" ? retryOf(r) : null;
      const onRow = again !== null ? () => openNew({ source: again }) : r.workspaceId && navigation ? () => navigation.openWorkspace({ workspaceId: r.workspaceId! }) : undefined;
      return <View key={r.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 56 : 40 }}>
        {l.tone === "busy" ? <Spinner color={c.foregroundMuted} size={13} label="Starting" /> : <Icon name={l.tone === "failed" ? "TriangleAlert" : "CircleCheck"} size={15} color={color} />}
        <Pressable accessibilityRole="button" accessibilityLabel={`${l.title}. ${l.line}${again !== null ? ". Try again" : ""}`} disabled={!onRow} onPress={onRow}
          style={(s: Hover & { focused?: boolean }) => ({ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, justifyContent: "center", paddingVertical: 4, borderRadius: 6, backgroundColor: s.hovered && onRow ? c.surface1 : "transparent", ...focusRing(c, s.focused) })}>
          <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13 }}>{l.title}</Text>
          <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: 12 }}>{l.line}</Text>
        </Pressable>
        {again !== null && <Pressable accessibilityRole="button" accessibilityLabel={`Try ${r.title} again`} onPress={() => openNew({ source: again })} style={(s: Hover & { focused?: boolean }) => ({ paddingHorizontal: 10, minHeight: compact ? 44 : 28, minWidth: 44, borderRadius: 6, justifyContent: "center", backgroundColor: s.hovered ? c.surface1 : "transparent", ...focusRing(c, s.focused) })}>
          <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Try again</Text>
        </Pressable>}
        {l.undo && <Pressable accessibilityRole="button" accessibilityLabel={`Undo ${r.title}`} onPress={() => void undo(r)} style={(s: Hover & { focused?: boolean }) => ({ paddingHorizontal: 10, minHeight: compact ? 44 : 28, minWidth: 44, borderRadius: 6, justifyContent: "center", backgroundColor: s.hovered ? c.surface1 : "transparent", ...focusRing(c, s.focused) })}>
          <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>Undo</Text>
        </Pressable>}
      </View>;
    })}
  </View>;
}
export { UNDO_MINUTES };

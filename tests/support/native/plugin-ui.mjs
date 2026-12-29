// @getpaseo/plugin/client/ui under the strict native stand-in (./react-native.mjs).
import { createContext, createElement, useContext, useLayoutEffect } from "react";
import { View, Text, TextInput as RNTextInput, ScrollView as RNScrollView, Modal as RNModal } from "./react-native.mjs";
export const Icon = props => createElement(View, { accessibilityElementsHidden: true, ...props, children: undefined });
export const ScrollView = RNScrollView;
export const FlatList = ({ data = [], renderItem, ...rest }) => createElement(RNScrollView, rest, data.map((item, index) => createElement(View, { key: index }, renderItem({ item, index }))));
export const TextInput = RNTextInput;
const box = props => createElement(View, null, props.children);
/** Whether the host panel around a surface is on screen. On the web Paseo keeps a closed phone sidebar mounted as an inactive one. */
export const HostPanelActive = createContext(true);
/** How often the host refused a sheet (HostPanelActive false). */
export const refusals = { count: 0 };
// The host's Modal: a title over its body (Modal.Content). In an inactive panel Paseo 0.20+ draws nothing and reports a
// close at once (its AdaptiveModalSheet), whoever opened it.
export const Modal = Object.assign(({ title, open, onOpenChange, children }) => {
  const active = useContext(HostPanelActive);
  useLayoutEffect(() => { if (open && !active) { refusals.count++; onOpenChange?.(false); } }, [open, active, onOpenChange]);
  return open && active ? createElement(RNModal, { visible: true, onRequestClose: () => onOpenChange?.(false) }, createElement(Text, null, title), children) : null;
}, { Content: box });
export const SettingsAction = box, SettingsCard = box, SettingsRow = box, SettingsSection = box, SettingsSelect = box, SettingsSwitch = box, ComposerPill = box;
// What was copied, in order (tests read it).
export const copied = [];
let refuses = false;
/** The clipboard refuses until turned off again. */
export const failCopies = on => { refuses = on; };
export const copyText = async text => { if (refuses) throw new Error("clipboard refused"); copied.push(text); };
/** What the host's error toasts said, in order. */
export const errorToasts = [];
/** What a rendered component said through Paseo's toast (`show`), in order. */
export const shownToasts = [];
export const useToast = () => ({ show(message) { shownToasts.push(message); }, success() {}, error: message => { errorToasts.push(message); }, info() {} });
export { Text };
export const WorkspaceRowBadge = props => createElement(View, { testID: "row-badge", accessibilityLabel: props.accessibilityLabel }, createElement(Text, null, props.label ?? ""));
// Paseo 0.20+'s chat components: absent by default (an older app); a test sets them with setHostChat.
export let AgentChat;
export const setHostChat = ({ agentChat } = {}) => { AgentChat = agentChat; };
/** Paseo's sidebar row draws its trailing slot: a test reads the counts and buttons Follow-up puts there. */
export const SidebarRow = ({ trailing, ...props }) => box({ ...props, children: trailing });

import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Platform, ScrollView, View, type GestureResponderEvent } from "react-native";
import { Pressable } from "./text";
import { FILL } from "./full-window";
import { STABLE_GUTTER } from "./scroll-gutter";
import { MAX_ZOOM, moveZoom, NO_ZOOM, type Point, type Zoom } from "../shared/image-zoom";

/** Whether an opened image zooms in the viewer itself: the phone apps. A browser zooms its own page. */
export const zoomsHere = () => Platform.OS !== "web";
/** A finger that moved less than this is a tap. */
const TAP_SLOP = 8;
/** How long one still finger rests before it holds, so a pinch's first finger never does. */
const HOLD_MS = 150;
type Layer = { top: number; bottom: number; onTap: (onImage: boolean) => void; onHold?: (held: boolean) => void; children: ReactNode };

/**
 * The layer an opened image zooms in (`an-opened-image-zooms`, invariant 1405.2): two fingers zoom, one moves it, in
 * every viewer. It fills the window, so a zoomed image can be caught anywhere; draw it after the dim and before the X
 * and the moves, which then stay on top. `top` and `bottom` are what those take: the image opens in the middle of the
 * rest. iOS has the platform's own zoom (ScrollView's `maximumZoomScale`, which Android's ScrollView ignores); Android
 * gets the same from the touches themselves, since a plugin can't import the host's gesture library.
 *
 * A tap says whether it was on the image; `onHold` is one finger resting on it (a pair's other side).
 */
export function Zoomable({ top, bottom, onTap, onHold, label, children }: Layer & { label?: string }) {
  const named = label ? { accessible: true, accessibilityRole: "button" as const, accessibilityLabel: label } : { accessible: false };
  if (Platform.OS === "ios") return <ScrollView style={[STABLE_GUTTER, FILL]} contentContainerStyle={{ flexGrow: 1 }} maximumZoomScale={MAX_ZOOM} minimumZoomScale={1} centerContent showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
    <Pressable accessible={false} onPress={() => onTap(false)} style={{ flexGrow: 1, alignItems: "center", justifyContent: "center", paddingTop: top, paddingBottom: bottom }}>
      <Pressable {...named} unstable_pressDelay={HOLD_MS} onPress={() => onTap(true)} onPressIn={onHold && (() => onHold(true))} onPressOut={onHold && (() => onHold(false))}>{children}</Pressable>
    </Pressable>
  </ScrollView>;
  return <TouchZoom top={top} bottom={bottom} onTap={onTap} onHold={onHold} named={named}>{children}</TouchZoom>;
}

type Size = { width: number; height: number };
type Touch = { x: Animated.Value; y: Animated.Value; scale: Animated.Value; view: Zoom; layer: Size; size: Size; start: { view: Zoom; touches: Point[] } | null; tap: Point | null; holding: boolean; hold?: (held: boolean) => void; timer?: ReturnType<typeof setTimeout> };

function TouchZoom({ top, bottom, onTap, onHold, named, children }: Layer & { named: object }) {
  /** The touch in progress. `start`: the fingers and the zoom the move began from, anew whenever a finger joins or lifts. `tap`: where one finger went down, while it can still be a tap. `hold`: the callback the touch began with, so a hold ends where it began. */
  const g = useRef<Touch>({ x: new Animated.Value(0), y: new Animated.Value(0), scale: new Animated.Value(1), view: NO_ZOOM, layer: { width: 0, height: 0 }, size: { width: 0, height: 0 }, start: null, tap: null, holding: false }).current;
  const place = () => {
    const room = { width: g.layer.width, height: Math.max(1, g.layer.height - top - bottom) };
    return { center: { x: room.width / 2, y: top + room.height / 2 }, size: g.size, room };
  };
  const letGo = () => {
    clearTimeout(g.timer);
    if (g.holding) { g.holding = false; g.hold?.(false); }
  };
  useEffect(() => () => clearTimeout(g.timer), []);
  const fingers = (e: GestureResponderEvent): Point[] => {
    const t = e.nativeEvent.touches ?? [];
    return (t.length ? t.slice(0, 2) : [e.nativeEvent]).map(p => ({ x: p.pageX, y: p.pageY }));
  };
  const onImage = (p: Point) => {
    const { center, size } = place(); const v = g.view;
    return Math.abs(p.x - center.x - v.x) <= size.width * v.scale / 2 && Math.abs(p.y - center.y - v.y) <= size.height * v.scale / 2;
  };
  const end = () => { letGo(); g.start = null; };
  const show = (v: Zoom) => { g.x.setValue(v.x); g.y.setValue(v.y); g.scale.setValue(v.scale); };
  /** The room or the image has another size (a turned phone, a pair's other side): the image stays in its room. A hold only borrows the place, and a finger that is down goes on from here. */
  const resized = () => {
    const at = place(); const v = moveZoom({ view: g.view, touches: [at.center] }, [at.center], at);
    if (!g.holding) g.view = v;
    if (g.start) g.start = { view: g.view, touches: [] };
    show(v);
  };
  const move = (e: GestureResponderEvent) => {
    const touches = fingers(e); const { start, tap } = g;
    if (!start) return;
    if (tap && (touches.length > 1 || Math.hypot(touches[0]!.x - tap.x, touches[0]!.y - tap.y) > TAP_SLOP)) { g.tap = null; letGo(); }
    if (touches.length !== start.touches.length) g.start = { view: g.view, touches };
    else if (!g.tap) show(g.view = moveZoom(start, touches, place()));
  };
  return <View {...named} style={{ ...FILL, alignItems: "center", justifyContent: "center", paddingTop: top, paddingBottom: bottom }}
    onLayout={e => { g.layer = e.nativeEvent.layout; resized(); }}
    onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
    onResponderGrant={e => {
      const touches = fingers(e);
      g.start = { view: g.view, touches }; g.tap = touches.length === 1 ? touches[0]! : null; g.hold = onHold;
      if (onHold && g.tap) g.timer = setTimeout(() => { g.holding = true; onHold(true); }, HOLD_MS);
    }}
    // A finger that lands may rest there without a move, and may stand in for one that lifted: the move starts over.
    onResponderStart={e => { if (g.start) g.start.touches = []; move(e); }} onResponderMove={move}
    onResponderRelease={() => {
      const tap = g.holding ? null : g.tap;
      end();
      if (tap) onTap(onImage(tap));
    }}
    onResponderTerminate={end}>
    <Animated.View pointerEvents="none" onLayout={e => { g.size = e.nativeEvent.layout; resized(); }}
      style={{ transform: [{ translateX: g.x }, { translateY: g.y }, { scale: g.scale }] }}>{children}</Animated.View>
  </View>;
}

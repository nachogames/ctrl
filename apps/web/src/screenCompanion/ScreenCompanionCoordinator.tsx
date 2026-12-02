import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import type {
  DesktopBridge,
  DesktopScreenCompanionCapture,
  DesktopScreenCompanionClicked,
  DesktopScreenCompanionEvent,
  DesktopScreenCompanionIsland,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import type { ScreenDrawReference } from "@t3tools/shared/screenDraw";
import {
  htmlRenderFileName,
  htmlRenderTheme,
  htmlRenderThemeFragment,
} from "@t3tools/shared/htmlRender";
import { T3_CODE_LIGHT_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { screenDrawFromToolItem } from "@t3tools/shared/toolOutput";
import { use, useEffect, useRef, useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { useComposerDraftStore } from "~/composerDraftStore";
import { newMessageId } from "~/lib/utils";
import { spokenOpening } from "@t3tools/client-runtime/spoken-opening";
import { replySpeaker } from "~/speech/replySpeaker";
import { useReplySpeaking } from "~/speech/voiceMode";
import { useStableCallback } from "../hooks/useStableCallback";
import { useDictationEnvironmentId } from "../state/dictation";
import { useThreadShell, useThreadVisibleTurnItems } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { shiftEnvironmentIdAtom, shiftThreadIdAtom } from "../state/shiftEnvironment";
import { useSpeechState } from "../state/speech";
import { threadEnvironment } from "../state/threads";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { startCompanionDictation } from "./companionDictation";
import {
  captionText,
  companionModelSelection,
  sameModel,
  shiftHomeModel,
  type ModelSwap,
  formatTimings,
  islandPhase,
  scriptLines,
  sentenceSays,
  type ScriptLine,
  toolActivityText,
  voiceSetupText,
  type IslandTimings,
} from "./companionIsland";

/** Longest the voice waits for Shift's drawing, so marks exist when their words are read. */
const SPEECH_HOLD_MS = 2500;
/** Longest a drawing waits for Shift's voice to start before every mark is drawn anyway. */
const DRAWING_VOICE_WAIT_MS = 2500;
/** A transcript that never arrives must not leave the screen saying "Thinking". */
const DICTATION_FINISH_TIMEOUT_MS = 20_000;

/** Dark ink on the overlay's paper card, whatever the app's own theme is. */
const PAPER_THEME = (() => {
  const light = htmlRenderTheme(T3_CODE_LIGHT_THEME_COLORS, "light");
  return htmlRenderThemeFragment({
    appearance: "light",
    variables: {
      ...light.variables,
      "--background": "transparent",
      "--foreground": "#24201a",
      "--card": "#f3ead0",
      "--card-foreground": "#24201a",
      "--muted": "#ece3c8",
      "--muted-foreground": "#6f6550",
      "--border": "#d9cdab",
    },
  });
})();

type Drawing = ScreenDrawReference & { readonly id: string };

function captureMessage(text: string, capture: DesktopScreenCompanionCapture | null) {
  const heard = text.length > 0 ? text : "(The user pointed without speaking.)";
  return capture === null
    ? `[Screen] ${heard}\n\n(The screen capture failed, so there is no picture.)`
    : `[Screen] ${heard}\n\nThe capture is ${capture.width}×${capture.height} pixels. screen_draw strokes use these pixel coordinates. Answer in screen_draw's script, with a <mark name="…"/> before the words each stroke goes with.`;
}

function clickedText(clicked: DesktopScreenCompanionClicked | null) {
  if (clicked === null) return "";
  const what = clicked.label === "" ? `a ${clicked.role}` : `"${clicked.label}" (${clicked.role})`;
  const where =
    clicked.onMark === true
      ? ", which is what you marked"
      : clicked.onMark === false
        ? ", which is not what you marked"
        : "";
  return ` They clicked ${what}${where}.`;
}

function stepMessage(
  capture: DesktopScreenCompanionCapture | null,
  x: number,
  y: number,
  clicked: DesktopScreenCompanionClicked | null,
) {
  return capture === null
    ? `[Screen] The user clicked, but the screen capture failed.${clickedText(clicked)} Ask them what they see now.`
    : `[Screen] The user clicked at (${x}, ${y}) while you were guiding them.${clickedText(clicked)} This is the screen now, ${capture.width}×${capture.height} pixels. Your last words may still be playing, so open with a short bridge such as "Nice," then show the next step, or tell them they are done.`;
}

/**
 * Hold Control+Option anywhere on the Mac, point and talk: the screen and what
 * was said go to Shift, Shift's reply is read aloud, and what it draws with
 * `screen_draw` appears on screen. Desktop only; renders nothing in the window.
 */
export function ScreenCompanionCoordinator() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const environmentId = useAtomValue(shiftEnvironmentIdAtom);
  const threadId = useAtomValue(shiftThreadIdAtom);
  if (!bridge?.onScreenCompanionEvent || environmentId === null || threadId === null) return null;
  return (
    <ScreenCompanion
      key={`${environmentId}:${threadId}`}
      bridge={bridge}
      environmentId={environmentId}
      threadId={threadId}
    />
  );
}

function ScreenCompanion(props: {
  readonly bridge: DesktopBridge;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { bridge, environmentId } = props;
  const registry = use(RegistryContext);
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const thread = useThreadShell(threadRef);
  const items = useThreadVisibleTurnItems(threadRef);
  const dictationEnvironmentId = useDictationEnvironmentId(environmentId);
  const { state: speech } = useSpeechState(environmentId);
  const speakReplies = speech?.ready === true;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  /** Shift talks back here, so the companion turns spoken replies on the first time it is used. */
  const turnOnVoice = () => {
    if (speech === null || !speech.supported || speech.settings.enabled) return;
    void updateSettings({ environmentId, input: { patch: { speech: { enabled: true } } } });
  };
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn);
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  /** True when the Mac's system voice can speak (it can be a Siri voice); Kokoro is the fallback. */
  const [macVoice, setMacVoice] = useState(false);
  const checkMacVoice = useStableCallback(
    () => void bridge.getScreenCompanionVoice?.().then((voice) => setMacVoice(voice !== null)),
  );
  /** Sentences queued on the Mac voice, by key, until they finish. */
  const macLines = useRef(
    new Map<
      string,
      {
        readonly sentence: string;
        readonly messageId: string;
        readonly asked: number;
        readonly marks?: ScriptLine["marks"];
      }
    >(),
  );
  /** Script marks the voice has reached; their strokes are drawn. */
  const [reached, setReached] = useState<ReadonlySet<string>>(new Set());
  const reach = (names: ReadonlyArray<string>) => {
    if (names.length > 0) setReached((current) => new Set([...current, ...names]));
  };
  /** The drawing whose script went to the voice, and its sentences for Kokoro to report against. */
  const scriptSpoken = useRef<string | null>(null);
  const kokoroScript = useRef<ReadonlyArray<ScriptLine>>([]);
  /** Per reply, how many of its sentences were queued on the Mac voice. */
  const macSent = useRef(new Map<string, number>());
  const [macBusy, setMacBusy] = useState(false);
  /** The words of the sentence being said, up to the latest one. */
  const [speakingNow, setSpeakingNow] = useState("");
  const hushMac = () => {
    macLines.current.clear();
    void bridge.hushScreenCompanion?.();
    setSpeakingNow("");
    setMacBusy(false);
  };
  const speaking = useReplySpeaking() || macBusy;
  const [listening, setListening] = useState(false);
  /** A question went out (or is being transcribed) and the island follows its answer. */
  const [asking, setAsking] = useState(false);
  /** What the user said: live words while they hold the keys, then the transcript. */
  const [heard, setHeard] = useState("");
  const [timings, setTimings] = useState<IslandTimings>({});
  /** The drawing the user cleared from the screen; the island stops offering Clear for it. */
  const [clearedId, setClearedId] = useState<string | null>(null);
  /** The drawing the desktop overlay is showing. */
  const [shownId, setShownId] = useState<string | null>(null);
  /** The voice stopped waiting for this answer's drawing. */
  const [holdOver, setHoldOver] = useState(false);
  /** `performance.now()` when the keys were let go or the walkthrough click was captured. */
  const askedAt = useRef(0);
  const timed = useRef(new Set<string>());
  const markTiming = useStableCallback((key: keyof IslandTimings, at: number, asked: number) => {
    if (asked !== askedAt.current) return;
    setTimings((current) =>
      current[key] === undefined ? { ...current, [key]: Math.max(0, at - asked) } : current,
    );
  });

  /** Items already in the thread when the last companion message went out; only later ones answer it. */
  const [answering, setAnswering] = useState<ReadonlySet<string> | null>(null);
  // The newest screen_draw since the last companion message; each call replaces the one before.
  let drawing: Drawing | null = null;
  if (answering !== null)
    for (const { item } of items) {
      if (answering.has(item.id) || item.type !== "dynamic_tool" || item.status !== "completed")
        continue;
      const reference = screenDrawFromToolItem(item);
      if (reference !== undefined) drawing = { id: item.id, ...reference };
    }
  // Shift often says a sentence before it draws, so only a finished turn without a drawing ends "Thinking".
  const working =
    thread !== null &&
    thread.latestRun !== null &&
    ["preparing", "queued", "starting", "running"].includes(thread.latestRun.status);
  const dictation = useRef<ReturnType<typeof startCompanionDictation> | null>(null);
  /** The answer whose reply already ended the overlay's "Thinking" note. */
  const settledAnswer = useRef<ReadonlySet<string> | null>(null);

  /** Replies from before the current question; their sentences may still be playing. */
  const earlierReplies = useRef<ReadonlySet<string>>(new Set());
  /** Sentences of the current answer that have started playing, in order. */
  const [spoken, setSpoken] = useState<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the speaker, outside React, as each sentence starts playing
  useEffect(
    () =>
      replySpeaker.onSentence((messageId, text) => {
        if (earlierReplies.current.has(messageId)) return;
        setSpoken((current) => [...current, text]);
        // Kokoro reports whole sentences, so a script's marks are reached as their sentence starts.
        const line = kokoroScript.current.find((candidate) => candidate.text === text.trim());
        if (line !== undefined)
          setReached((current) => new Set([...current, ...line.marks.map((mark) => mark.name)]));
      }),
    [],
  );

  /** The last screen question's switch onto the fast model, undone once Shift is idle. */
  const swap = useRef<ModelSwap | null>(null);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata);

  const send = useStableCallback(
    (message: string, capture: DesktopScreenCompanionCapture | null) => {
      if (thread === null) return;
      const earlier = items.flatMap(({ item }) =>
        item.type === "assistant_message" ? [item.messageId] : [],
      );
      replySpeaker.markHeard(earlier);
      earlierReplies.current = new Set(earlier);
      setAnswering(new Set(items.map(({ item }) => item.id)));
      const attachments =
        capture === null
          ? []
          : [
              {
                type: "image" as const,
                name: "screen.jpg",
                mimeType: "image/jpeg",
                sizeBytes: capture.sizeBytes,
                dataUrl: capture.dataUrl,
              },
            ];
      // A message's model becomes the thread's, so Shift's own model is remembered and put back after.
      const draft = useComposerDraftStore
        .getState()
        .getComposerDraft(scopeThreadRef(environmentId, props.threadId));
      const pickedProvider = draft?.activeProvider ?? null;
      const home = shiftHomeModel({
        thread: thread.modelSelection,
        picked:
          pickedProvider === null
            ? null
            : (draft?.modelSelectionByProvider[pickedProvider] ?? null),
        swap: swap.current,
      });
      const fast = companionModelSelection(home, providers);
      swap.current = fast === undefined ? null : { home, fast };
      void startThreadTurn({
        environmentId,
        input: {
          threadId: props.threadId,
          ...(fast === undefined ? {} : { modelSelection: fast }),
          message: { messageId: newMessageId(), role: "user", text: message, attachments },
          titleSeed: deriveThreadTitleSeed({ text: message, attachments }),
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
          createdAt: new Date().toISOString(),
        },
      }).then((result) => {
        if (result._tag === "Success") return;
        console.error("Screen companion could not send to Shift", result);
        void bridge.clearScreenCompanion?.();
      });
    },
  );

  /** Starts timing a new question; returns its start so late results from older ones are ignored. */
  const beginAsk = () => {
    const at = performance.now();
    setAsking(true);
    askedAt.current = at;
    timed.current = new Set();
    setSpoken([]);
    setReached(new Set());
    setHoldOver(false);
    setTimings({});
    return at;
  };

  const onEvent = useStableCallback((event: DesktopScreenCompanionEvent) => {
    switch (event.type) {
      case "hold-start":
        checkMacVoice();
        if (!macVoice) turnOnVoice();
        replySpeaker.stop();
        hushMac();
        setAnswering(null);
        setAsking(false);
        setListening(true);
        setHeard("");
        dictation.current?.cancel();
        dictation.current =
          dictationEnvironmentId === null
            ? null
            : startCompanionDictation({
                registry,
                environmentId: dictationEnvironmentId,
                onPartial: setHeard,
              });
        return;
      case "hold-end": {
        setListening(false);
        const asked = beginAsk();
        const recording = dictation.current;
        dictation.current = null;
        const heard =
          recording === null
            ? Promise.resolve("")
            : Promise.race([
                recording.finish(),
                new Promise<string>((resolve) =>
                  setTimeout(() => resolve(""), DICTATION_FINISH_TIMEOUT_MS),
                ),
              ]);
        void heard.then((text) => {
          markTiming("heard", performance.now(), asked);
          if (text !== "") setHeard(text);
          send(captureMessage(text, event.capture), event.capture);
        });
        return;
      }
      case "step":
        // Shift finishes what it was saying; the next step is read after it, like one conversation.
        beginAsk();
        setHeard("");
        send(stepMessage(event.capture, event.x, event.y, event.clicked), event.capture);
        return;
      case "chip":
        replySpeaker.stop();
        hushMac();
        beginAsk();
        setHeard(event.text);
        // No new capture: the drawing being answered was made on the last one.
        send(`[Screen] ${event.text}`, null);
        return;
      case "speech": {
        const line = macLines.current.get(event.key);
        if (line === undefined) return;
        const marks = line.marks ?? [];
        if (event.phase === "start") {
          setMacBusy(true);
          markTiming("voice", performance.now(), line.asked);
          reach(marks.filter((mark) => mark.at === 0).map((mark) => mark.name));
        } else if (event.phase === "word" && event.end !== undefined) {
          const end = event.end;
          setSpeakingNow(line.sentence.slice(0, end));
          reach(marks.filter((mark) => mark.at < end).map((mark) => mark.name));
        } else if (event.phase === "end") {
          reach(marks.map((mark) => mark.name));
          macLines.current.delete(event.key);
          setSpeakingNow("");
          if (macLines.current.size === 0) setMacBusy(false);
          if (!earlierReplies.current.has(line.messageId))
            setSpoken((current) => [...current, line.sentence]);
        }
        return;
      }
      case "cleared":
        setClearedId(drawing?.id ?? null);
        return;
      case "stop":
        replySpeaker.stop();
        hushMac();
        setAnswering(null);
        setAsking(false);
        if (working)
          void interruptThreadTurn({ environmentId, input: { threadId: props.threadId } });
        return;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- turns the desktop's Control+Option listener on while Shift is available and receives its events
  useEffect(() => {
    const unsubscribe = bridge.onScreenCompanionEvent?.(onEvent);
    void bridge.setScreenCompanionEnabled?.(true).then(checkMacVoice);
    return () => {
      unsubscribe?.();
      void bridge.setScreenCompanionEnabled?.(false);
      dictation.current?.cancel();
      dictation.current = null;
    };
  }, [bridge, checkMacVoice, onEvent]);

  const drew = drawing !== null;
  const drawingItemId = drawing?.id ?? null;
  /** A drawing with a script is the spoken answer; the reply's own text is not read. */
  const drawingScript = drawing?.script ?? null;
  // Once Shift is idle again, its own model goes back on the thread for ordinary chats.
  const threadSelection = thread?.modelSelection ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores Shift's model on the server once a screen question has finished
  useEffect(() => {
    const current = swap.current;
    // Only the fast model this put on is undone; a model the user chose stays.
    if (working || current === null || threadSelection === null) return;
    if (!sameModel(threadSelection, current.fast)) return;
    swap.current = null;
    void updateThreadMetadata({
      environmentId,
      input: { threadId: props.threadId, modelSelection: current.home },
    });
  }, [environmentId, props.threadId, threadSelection, updateThreadMetadata, working]);
  // Shift draws before it speaks; its words wait for the drawing so each mark lands on them.
  const textSeen = timings.text !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer outside React caps how long the voice waits for a drawing
  useEffect(() => {
    if (!textSeen) return;
    const timer = setTimeout(() => setHoldOver(true), SPEECH_HOLD_MS);
    return () => clearTimeout(timer);
  }, [textSeen]);
  const holdSpeech = !drew && working && !holdOver;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Shift's replies to a screen question aloud as they stream in, and ends the overlay's "Thinking" note
  useEffect(() => {
    if (answering === null) return;
    let replied = false;
    const asked = askedAt.current;
    // Codex often writes an intro, draws, then writes the answer again; only the answer is read.
    const drawingIndex =
      drawingItemId === null ? -1 : items.findIndex(({ item }) => item.id === drawingItemId);
    const answerAfterDrawing =
      drawingIndex >= 0 &&
      items
        .slice(drawingIndex + 1)
        .some(({ item }) => item.type === "assistant_message" && item.text.trim() !== "");
    if (
      drawingScript !== null &&
      drawingItemId !== null &&
      scriptSpoken.current !== drawingItemId
    ) {
      scriptSpoken.current = drawingItemId;
      const lines = scriptLines(drawingScript);
      if (macVoice)
        lines.forEach((line, index) => {
          const key = `${asked}:${drawingItemId}:${index}`;
          macLines.current.set(key, {
            sentence: line.text,
            messageId: drawingItemId,
            asked,
            marks: line.marks,
          });
          void bridge.speakScreenCompanion?.({ key, text: line.text });
        });
      else if (speakReplies) {
        kokoroScript.current = lines;
        void replySpeaker
          .whenPlaying(`script:${drawingItemId}`)
          .then((at) => markTiming("voice", at, asked));
        replySpeaker.feed({
          registry,
          environmentId,
          messageId: `script:${drawingItemId}`,
          text: lines.map((line) => line.text).join("\n"),
          streaming: false,
        });
      }
    }
    for (let index = 0; index < items.length; index++) {
      const { item } = items[index]!;
      if (answering.has(item.id) || item.type !== "assistant_message") continue;
      if (drawingIndex >= 0 && index < drawingIndex && (answerAfterDrawing || working)) continue;
      if (!item.streaming) replied = true;
      if (item.text.trim() !== "" && !timed.current.has(item.messageId)) {
        timed.current.add(item.messageId);
        markTiming("text", performance.now(), asked);
        void replySpeaker.whenPlaying(item.messageId).then((at) => markTiming("voice", at, asked));
      }
      if (holdSpeech || drawingScript !== null) continue;
      if (macVoice) {
        const sent = macSent.current.get(item.messageId) ?? 0;
        const { sentences } = spokenOpening(item.text, item.streaming);
        sentences.slice(sent).forEach((sentence, offset) => {
          const key = `${asked}:${item.messageId}:${sent + offset}`;
          macLines.current.set(key, { sentence, messageId: item.messageId, asked });
          void bridge.speakScreenCompanion?.({ key, text: sentence });
        });
        macSent.current.set(item.messageId, Math.max(sent, sentences.length));
      } else if (speakReplies)
        replySpeaker.feed({
          registry,
          environmentId,
          messageId: item.messageId,
          text: item.text,
          streaming: item.streaming,
        });
    }
    if (replied && !working && !drew && settledAnswer.current !== answering) {
      settledAnswer.current = answering;
      void bridge.clearScreenCompanion?.();
    }
  }, [
    answering,
    bridge,
    drawingItemId,
    drawingScript,
    drew,
    environmentId,
    holdSpeech,
    items,
    macVoice,
    markTiming,
    registry,
    speakReplies,
    working,
  ]);

  // What the island under the notch shows for the question being answered.
  let reply = "";
  const activity: Array<{ text: string; done: boolean }> = [];
  let toolRunning = false;
  let answered = false;
  if (answering !== null)
    for (const { item } of items) {
      if (answering.has(item.id) || item.type === "user_message") continue;
      answered = true;
      if (item.type === "assistant_message") reply = captionText(item.text);
      else if (item.type === "dynamic_tool") {
        const running = item.status !== "completed" && item.status !== "failed";
        if (running) toolRunning = true;
        activity.push({ text: toolActivityText(item.toolName, running), done: !running });
      }
    }
  const voiceSetup = speech === null ? null : voiceSetupText(speech);
  if (voiceSetup !== null) activity.unshift({ text: voiceSetup, done: false });
  const island: DesktopScreenCompanionIsland = {
    phase: islandPhase({
      listening,
      asking,
      speaking,
      toolRunning,
      // Until Shift's turn has started and produced something, the question is still being worked on.
      runActive: working || !answered,
      waitingForClick: drawing?.waitForClick === true,
    }),
    heard,
    reply,
    activity,
    timing: formatTimings(timings),
    canClear: drawing !== null && shownId === drawing.id && clearedId !== drawing.id,
  };
  const islandKey = JSON.stringify(island);
  const lastIsland = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the companion's state into the native island, a window outside React
  useEffect(() => {
    if (islandKey === lastIsland.current) return;
    lastIsland.current = islandKey;
    void bridge.setScreenCompanionIsland?.(JSON.parse(islandKey) as DesktopScreenCompanionIsland);
    if (island.phase === "done" && island.timing !== "")
      console.info(`[screen companion] ${island.timing}`);
  }, [bridge, island.phase, island.timing, islandKey]);

  // Each mark is drawn as Shift says its words; a mark without words waits for the voice to start.
  // Without a voice, once the answer has been read, or after a wait with no voice, all of them draw.
  const drawingId = drawing?.id ?? null;
  const [voiceWaitOver, setVoiceWaitOver] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer outside React caps how long a drawing waits for speech
  useEffect(() => {
    if (drawingId === null) return;
    const timer = setTimeout(() => setVoiceWaitOver(drawingId), DRAWING_VOICE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [drawingId]);
  // With the Mac voice, the sentence being said counts word by word, so a mark lands on its words.
  const heardSoFar = speakingNow === "" ? spoken : [...spoken, speakingNow];
  const readAll =
    (!speakReplies && !macVoice) ||
    // Shift draws before it speaks, so no text yet only means "draw it all" once the turn is over.
    (reply === "" && !working) ||
    (heardSoFar.length === 0 && voiceWaitOver === drawingId) ||
    (heardSoFar.length > 0 && !speaking && !working);
  const cued =
    drawing === null
      ? []
      : drawing.strokes.flatMap((stroke, index) => {
          if (readAll) return [index];
          // A scripted stroke waits for its mark; the others for their words, or at the
          // latest until as many sentences as their place in line have been said.
          if (stroke.mark !== undefined) return reached.has(stroke.mark) ? [index] : [];
          if (index < spoken.length) return [index];
          const say = stroke.say;
          if (say === undefined) return heardSoFar.length > 0 || macBusy ? [index] : [];
          return heardSoFar.some((sentence) => sentenceSays(sentence, say)) ? [index] : [];
        });
  const cuedKey =
    shownId !== null && shownId === drawingId && cued.length > 0
      ? `${drawingId}|${cued.join(",")}`
      : "";
  const sentCues = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the desktop overlay, outside React, which marks Shift has reached
  useEffect(() => {
    if (cuedKey === "" || cuedKey === sentCues.current) return;
    sentCues.current = cuedKey;
    void bridge.cueScreenCompanionStrokes?.(cuedKey.split("|")[1]!.split(",").map(Number));
  }, [bridge, cuedKey]);
  if (drawing === null) return null;
  const asked = askedAt.current;
  const shown = drawing.id;
  return (
    <ShowDrawing
      key={drawing.id}
      bridge={bridge}
      environmentId={environmentId}
      drawing={drawing}
      onShown={() => {
        setShownId(shown);
        markTiming("drawn", performance.now(), asked);
      }}
    />
  );
}

/** Mints the card's page URL, then shows the drawing. */
function ShowDrawing(props: {
  readonly bridge: DesktopBridge;
  readonly environmentId: EnvironmentId;
  readonly drawing: Drawing;
  readonly onShown: () => void;
}) {
  const { card } = props.drawing;
  if (card === undefined)
    return <SendDrawing bridge={props.bridge} drawing={props.drawing} onShown={props.onShown} />;
  return <ShowCardDrawing {...props} card={card} />;
}

function ShowCardDrawing(props: {
  readonly bridge: DesktopBridge;
  readonly environmentId: EnvironmentId;
  readonly drawing: Drawing;
  readonly card: NonNullable<Drawing["card"]>;
  readonly onShown: () => void;
}) {
  const assetUrl = useLongLivedAssetUrl(props.environmentId, {
    _tag: "attachment",
    attachmentId: props.card.attachmentId,
    fileName: htmlRenderFileName(props.card.title),
    mimeType: "text/html",
    disposition: "inline",
  });
  if (assetUrl._tag === "Failure")
    return <SendDrawing bridge={props.bridge} drawing={props.drawing} onShown={props.onShown} />;
  if (assetUrl._tag !== "Success") return null;
  return (
    <SendDrawing
      bridge={props.bridge}
      drawing={props.drawing}
      cardUrl={`${assetUrl.url.split("#")[0]}${PAPER_THEME}`}
      onShown={props.onShown}
    />
  );
}

/** Hands the drawing to the desktop overlay once. Without a card URL, the strokes, note and chips still show. */
function SendDrawing(props: {
  readonly bridge: DesktopBridge;
  readonly drawing: Drawing;
  readonly cardUrl?: string;
  readonly onShown: () => void;
}) {
  const shown = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the drawing to the desktop overlay, a window outside React
  useEffect(() => {
    if (shown.current) return;
    shown.current = true;
    const { strokes, note, chips, card, waitForClick } = props.drawing;
    void props.bridge
      .showScreenCompanionDrawing?.({
        ...(waitForClick === true ? { waitForClick } : {}),
        strokes: strokes.map((stroke) => ({ ...stroke })),
        ...(note === undefined
          ? {}
          : { note: { ...note, sketch: note.sketch.map((shape) => ({ ...shape })) } }),
        chips: [...chips],
        ...(card === undefined || props.cardUrl === undefined
          ? {}
          : { card: { url: props.cardUrl, title: card.title, height: card.height } }),
      })
      .then(props.onShown);
  }, [props.bridge, props.cardUrl, props.drawing, props.onShown]);
  return null;
}

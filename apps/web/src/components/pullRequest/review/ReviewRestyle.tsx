import { useAtomValue } from "@effect/atom-react";
import {
  pointsToRestyle,
  type ReviewRoundView,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ReviewSessionId } from "@t3tools/contracts/baseSchemas";
import type {
  ReviewCustomWritingStyle,
  ReviewWritingStyleSettings,
} from "@t3tools/contracts/settings";
import {
  deleteReviewStyle,
  MAX_CUSTOM_REVIEW_STYLES,
  REVIEW_WRITING_STYLE_PRESETS,
  resolveReviewWritingStyle,
  type ReviewStyleDraft,
  reviewWritingStyles,
  type ReviewWritingStyle,
  saveReviewStyleDraft,
} from "@t3tools/shared/reviewWritingStyles";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironment } from "~/state/environments";
import { reviewSessionEnvironment } from "~/state/reviewSessions";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useSearchableSetting } from "../../settings/settingsSearch";
import { Button } from "../../ui/button";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { ReviewStyleEditor } from "./ReviewStyleEditor";
import { ReviewStylePreview } from "./ReviewStylePreview";
import { useReviewCommand } from "./useReviewCommand";

/** The review environment's writing styles; built-ins alone on a server that predates them. */
function useReviewWritingStyles(environmentId: EnvironmentId): {
  styles: ReadonlyArray<ReviewWritingStyle>;
  selected: ReviewWritingStyle;
  custom: ReadonlyArray<ReviewCustomWritingStyle>;
  readonly supported: boolean;
} {
  const serverConfig = useEnvironment(environmentId)?.serverConfig;
  // Clients decode a default for the setting, so only the capability tells an older server apart.
  const setting =
    serverConfig?.environment.capabilities.reviewWritingStyles === true
      ? serverConfig.settings.reviewWritingStyle
      : undefined;
  return setting === undefined
    ? {
        styles: REVIEW_WRITING_STYLE_PRESETS,
        selected: REVIEW_WRITING_STYLE_PRESETS[0]!,
        custom: [],
        supported: false,
      }
    : {
        styles: reviewWritingStyles(setting),
        selected: resolveReviewWritingStyle(setting),
        custom: setting.custom,
        supported: true,
      };
}

/**
 * The card between the review's status and its workspace: pick the writing style for this review
 * and later ones, see what it reads like, and rewrite open points written in another style.
 */
export function ReviewWritingStyleCard({
  environmentId,
  sessionId,
  view,
}: {
  environmentId: EnvironmentId;
  sessionId: ReviewSessionId;
  /** The current round, when there is one. */
  view: ReviewRoundView | undefined;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { styles, selected, custom, supported } = useReviewWritingStyles(environmentId);
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: true });
  const canSave = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const request = useReviewCommand(reviewSessionEnvironment.request, gt`Could not rewrite`);
  const canRequest = useAtomValue(reviewSessionEnvironment.request.permissionAtom(environmentId));
  const navigate = useNavigate();
  const [showExample, setShowExample] = useState(false);
  // The style being written: a new one, or the selected custom one being edited.
  const [draft, setDraft] = useState<ReviewStyleDraft | null>(null);
  // Only while the click's request is on its way; the server's pending request takes over.
  const [sendingRewrite, setSendingRewrite] = useState(false);
  if (!supported) return null;
  const stale = view === undefined ? [] : pointsToRestyle(view, selected.id);
  const sending = sendingRewrite || view?.pendingRequest?.tag === "restyle";
  const from = new Set(stale.map((item) => item.writeupStyle ?? null));
  const fromLabel =
    from.size !== 1
      ? gt`another style`
      : from.has(null)
        ? gt`the old format`
        : (styles.find((style) => from.has(style.id))?.label ?? gt`another style`);
  const saveStyles = async (next: ReviewWritingStyleSettings) => {
    const result = await saveSettings({
      environmentId,
      input: {
        patch: { reviewWritingStyle: { selected: next.selected, custom: [...next.custom] } },
      },
    });
    if (result._tag === "Success") setDraft(null);
  };
  const setting = { selected: selected.id, custom };
  const rewrite = async () => {
    setSendingRewrite(true);
    await request({
      environmentId,
      input: { sessionId, request: { _tag: "restyle", style: selected.id } },
    });
    setSendingRewrite(false);
  };
  return (
    <section
      aria-label={gt`Writing style`}
      className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-background p-3 shadow-sm"
    >
      <div className="flex items-center gap-2">
        <p className="flex-1 text-2xs font-medium tracking-wider text-muted-foreground uppercase">
          <T>Writing style</T>
        </p>
        {selected.builtIn || draft !== null ? null : (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!canSave}
            onClick={() =>
              setDraft({
                editing: selected.id,
                name: selected.id,
                instructions: selected.instructions,
              })
            }
          >
            <T context="verb, edits the writing style">Edit</T>
          </Button>
        )}
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Manage writing styles in Settings`}
          title={gt`Manage writing styles in Settings`}
          onClick={() =>
            void navigate({
              to: "/settings/source-control",
              search: { machine: environmentId },
              hash: searchableSetting("review-writing-style").id,
            })
          }
        >
          <Settings2Icon aria-hidden="true" />
        </Button>
        <Button size="xs" variant="ghost-muted" onClick={() => setShowExample((open) => !open)}>
          {showExample ? gt`Hide example` : gt`See example`}
        </Button>
      </div>
      <ToggleGroup
        aria-label={gt`Writing style for this review and later ones`}
        className="flex-wrap"
        value={[selected.id]}
        disabled={!canSave}
        onValueChange={(next) => {
          const value = next[0];
          if (typeof value !== "string" || value === selected.id) return;
          void saveSettings({
            environmentId,
            input: { patch: { reviewWritingStyle: { selected: value } } },
          });
        }}
      >
        {styles.map((style) => (
          <Toggle key={style.id} value={style.id}>
            {style.label}
          </Toggle>
        ))}
      </ToggleGroup>
      {draft === null ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="self-start"
          disabled={!canSave || custom.length >= MAX_CUSTOM_REVIEW_STYLES}
          onClick={() => setDraft({ editing: null, name: "", instructions: "" })}
        >
          <PlusIcon aria-hidden="true" />
          <T>New style</T>
        </Button>
      ) : (
        <ReviewStyleEditor
          draft={draft}
          startFrom={selected}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => void saveStyles(saveReviewStyleDraft(setting, draft))}
          onDelete={
            draft.editing === null
              ? undefined
              : () => void saveStyles(deleteReviewStyle(setting, draft.editing ?? ""))
          }
        />
      )}
      {showExample ? <ReviewStylePreview style={selected} environmentId={environmentId} /> : null}
      {stale.length === 0 ? null : (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {gt`${plural(
              { count: stale.length },
              {
                one: part`${{ count: stale.length }} open point is in ${{ fromLabel }}.`,
                other: part`${{ count: stale.length }} open points are in ${{ fromLabel }}.`,
              },
            )}`}
          </span>
          <Button size="xs" disabled={!canRequest || sending} onClick={() => void rewrite()}>
            {sending ? gt`Rewriting…` : gt`Rewrite open points in ${{ label: selected.label }}`}
          </Button>
        </div>
      )}
    </section>
  );
}

import { useAtomValue } from "@effect/atom-react";
import {
  pointsToRestyle,
  type ReviewRoundView,
} from "@t3tools/client-runtime/state/review-sessions";
import type { EnvironmentId, ReviewSessionId } from "@t3tools/contracts/baseSchemas";
import type { ReviewWritingStyleSettings } from "@t3tools/contracts/settings";
import {
  deleteReviewStyle,
  MAX_CUSTOM_REVIEW_STYLES,
  MAX_REVIEW_STYLE_INSTRUCTIONS_LENGTH,
  MAX_REVIEW_STYLE_NAME_LENGTH,
  REVIEW_WRITING_STYLE_PRESETS,
  resolveReviewWritingStyle,
  type ReviewStyleDraft,
  reviewWritingStyles,
  saveReviewStyleDraft,
} from "@t3tools/shared/reviewWritingStyles";
import { part, plural, T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Chip } from "../../../components/ui/Chip";
import { useEnvironmentPresentation } from "../../../state/presentation";
import { reviewSessionEnvironment } from "../../../state/reviewSessions";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { PullRequestCardGroup } from "../PullRequestControls";
import { PullRequestMarkdown } from "../PullRequestMarkdown";
import { useReviewCommand } from "./useReviewCommand";

/**
 * How findings read: picking a style saves it for this review and every later one, an example
 * shows what it says, and Rewrite appears while open points are still in another style.
 */
export function ReviewWritingStyleCard(props: {
  readonly environmentId: EnvironmentId;
  readonly sessionId: ReviewSessionId;
  readonly view: ReviewRoundView | undefined;
}) {
  const gt = useGT();
  const { presentation } = useEnvironmentPresentation(props.environmentId);
  // Clients decode a default for the setting, so only the capability tells an older server apart.
  const setting =
    presentation?.serverConfig?.environment.capabilities.reviewWritingStyles === true
      ? presentation.serverConfig.settings?.reviewWritingStyle
      : undefined;
  const styles =
    setting === undefined ? REVIEW_WRITING_STYLE_PRESETS : reviewWritingStyles(setting);
  const selected =
    setting === undefined ? REVIEW_WRITING_STYLE_PRESETS[0]! : resolveReviewWritingStyle(setting);
  const canSave = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(props.environmentId),
  );
  const canRequest = useAtomValue(
    reviewSessionEnvironment.request.permissionAtom(props.environmentId),
  );
  const save = useAtomCommand(serverEnvironment.updateSettings, {
    label: "review writing style update",
    reportFailure: true,
  });
  const rewrite = useReviewCommand(reviewSessionEnvironment.request, "Could not rewrite");
  const [showExample, setShowExample] = useState(false);
  // Only while the press's request is on its way; the server's pending request takes over.
  const [sendingRewrite, setSendingRewrite] = useState(false);
  const rewriting = sendingRewrite || props.view?.pendingRequest?.tag === "restyle";
  // The open form: a new style, or the custom style named `editing`, fixed when Edit opened.
  const [form, setForm] = useState<ReviewStyleDraft | null>(null);
  // A server from before writing styles has no setting to save.
  const editable = setting !== undefined && canSave;
  const stale =
    setting === undefined || props.view === undefined
      ? []
      : pointsToRestyle(props.view, selected.id);
  const from = new Set(stale.map((item) => item.writeupStyle ?? null));
  const custom = setting?.custom ?? [];
  const full = custom.length >= MAX_CUSTOM_REVIEW_STYLES;
  const current = { selected: selected.id, custom };
  const saveStyles = async (next: ReviewWritingStyleSettings) => {
    const result = await save({
      environmentId: props.environmentId,
      input: {
        patch: { reviewWritingStyle: { selected: next.selected, custom: [...next.custom] } },
      },
    });
    if (result._tag === "Success") setForm(null);
  };
  const submit = () => {
    if (form === null || form.name.trim() === "" || form.instructions.trim() === "") return;
    void saveStyles(saveReviewStyleDraft(current, form));
  };
  const fromLabel =
    from.size !== 1
      ? gt`another style`
      : from.has(null)
        ? gt`the old format`
        : (styles.find((style) => from.has(style.id))?.label ?? gt`another style`);
  if (setting === undefined) return null;
  return (
    <PullRequestCardGroup>
      <View className="gap-3 p-4" accessibilityLabel={gt`Writing style`}>
        <View className="flex-row items-center">
          <Text className="flex-1 text-2xs font-t3-medium uppercase text-foreground-muted">
            <T>Writing style</T>
          </Text>
          {!selected.builtIn && editable && form === null ? (
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                setForm({
                  editing: selected.id,
                  name: selected.label,
                  instructions: selected.instructions,
                })
              }
              className="px-1 py-1 active:opacity-70"
            >
              <Text className="text-xs font-t3-medium text-primary-text">
                <T context="verb, edits a writing style">Edit</T>
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowExample((open) => !open)}
            className="px-1 py-1 active:opacity-70"
          >
            <Text className="text-xs font-t3-medium text-primary-text">
              {showExample ? gt`Hide example` : gt`See example`}
            </Text>
          </Pressable>
        </View>
        <View className="flex-row flex-wrap gap-2">
          {styles.map((style) => (
            <Chip
              key={style.id}
              size="small"
              label={style.label}
              selected={style.id === selected.id}
              disabled={!editable}
              onPress={() => {
                if (style.id === selected.id) return;
                void save({
                  environmentId: props.environmentId,
                  input: { patch: { reviewWritingStyle: { selected: style.id } } },
                });
              }}
            />
          ))}
          <Chip
            size="small"
            icon="plus"
            label={gt`New style`}
            accessibilityLabel={gt`New writing style`}
            disabled={!editable || full || form !== null}
            onPress={() => setForm({ editing: null, name: "", instructions: "" })}
          />
        </View>
        {form === null ? null : (
          <View className="gap-2 rounded-xl border border-border-subtle px-3 py-3">
            <AppTextInput
              accessibilityLabel={gt`Style name`}
              value={form.name}
              onChangeText={(name) => setForm({ ...form, name })}
              placeholder={gt`Style name`}
              maxLength={MAX_REVIEW_STYLE_NAME_LENGTH}
              className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
            />
            <AppTextInput
              accessibilityLabel={gt`How should each finding read?`}
              value={form.instructions}
              onChangeText={(instructions) => setForm({ ...form, instructions })}
              placeholder={gt`How should each finding read? For example: one sentence on what breaks, then the fix as a checklist.`}
              multiline
              maxLength={MAX_REVIEW_STYLE_INSTRUCTIONS_LENGTH}
              autoCapitalize="sentences"
              className="min-h-32 rounded-xl px-3 py-2 text-base text-foreground"
            />
            {form.editing === null ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setForm({ ...form, instructions: selected.instructions })}
                className="self-start px-1 py-1 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-primary-text">
                  {gt`Start from ${{ style: selected.label }}`}
                </Text>
              </Pressable>
            ) : null}
            <View className="flex-row items-center gap-2">
              {form.editing !== null ? (
                <Button
                  size="compact"
                  tone="danger"
                  label={gt({ context: "verb, deletes a writing style" })`Delete`}
                  onPress={() => void saveStyles(deleteReviewStyle(current, form.editing ?? ""))}
                />
              ) : null}
              <View className="flex-1" />
              <Button size="compact" label={gt`Cancel`} onPress={() => setForm(null)} />
              <Button
                size="compact"
                tone="primary"
                label={gt`Save`}
                disabled={form.name.trim() === "" || form.instructions.trim() === ""}
                onPress={submit}
              />
            </View>
          </View>
        )}
        {showExample ? (
          <View className="gap-2 rounded-xl border border-border-subtle px-3 py-2">
            <Text className="text-xs text-foreground-muted">{selected.description}</Text>
            {selected.example === null ? null : (
              <>
                <Text className="text-2xs font-t3-semibold uppercase text-foreground-muted">
                  <T>Example</T>
                </Text>
                <PullRequestMarkdown lineBreaks={false} markdown={selected.example} />
              </>
            )}
            <Text className="text-2xs font-t3-semibold uppercase text-foreground-muted">
              <T>Rules the agent follows</T>
            </Text>
            <PullRequestMarkdown lineBreaks={false} markdown={selected.rules} />
          </View>
        ) : null}
        {stale.length === 0 ? null : (
          <View className="gap-2 border-t border-border-subtle pt-3">
            <Text className="text-xs text-foreground-muted">
              {gt`${plural({ count: stale.length }, { one: part`${{ count: stale.length }} open point is`, other: part`${{ count: stale.length }} open points are` })} in ${{ style: fromLabel }}.`}
            </Text>
            <Button
              size="compact"
              tone="primary"
              label={
                rewriting ? gt`Rewriting…` : gt`Rewrite open points in ${{ style: selected.label }}`
              }
              disabled={!canRequest || rewriting}
              onPress={async () => {
                setSendingRewrite(true);
                await rewrite({
                  environmentId: props.environmentId,
                  input: {
                    sessionId: props.sessionId,
                    request: { _tag: "restyle", style: selected.id },
                  },
                });
                setSendingRewrite(false);
              }}
            />
          </View>
        )}
      </View>
    </PullRequestCardGroup>
  );
}

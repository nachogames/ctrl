import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import type { ReviewPendingChoice } from "@t3tools/contracts/reviewSession";
import { part, plural, T, useGT } from "gt-react";
import { Button } from "../../ui/button";

/** Confirms a round's apply; the review chat's agent does the work once the user says so. */
export function ReviewApplyDialog({
  open,
  onOpenChange,
  pullRequestNumber,
  lines,
  onApply,
  reviewer = false,
  existingPending = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pullRequestNumber: number;
  lines: ReadonlyArray<string>;
  onApply: (pendingReview?: ReviewPendingChoice) => void;
  /** Someone else's pull request: Apply prepares your pending review. */
  reviewer?: boolean;
  /** A pending review you already have on GitHub; you choose to add to it or start fresh. */
  existingPending?: { readonly comments: number } | null;
}) {
  const gt = useGT();
  const choosing = reviewer && existingPending !== null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {reviewer
              ? gt`Prepare your pending review on PR #${{ pullRequestNumber }}?`
              : gt`Apply approved findings to PR #${{ pullRequestNumber }}?`}
          </AlertDialogTitle>
          <ul className="flex list-disc flex-col gap-2 ps-5 text-sm">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {choosing ? (
            <p className="text-sm">
              {gt`${plural(
                { count: existingPending.comments },
                {
                  one: part`You already have a pending review on GitHub with ${{ count: existingPending.comments }} comment. Add these to it, or start fresh, which deletes that draft first.`,
                  other: part`You already have a pending review on GitHub with ${{ count: existingPending.comments }} comments. Add these to it, or start fresh, which deletes that draft first.`,
                },
              )}`}
            </p>
          ) : null}
          <AlertDialogDescription>
            {reviewer
              ? gt`It runs in the review chat, so you can watch it or stop it. You read and submit the review on GitHub.`
              : gt`It runs in the review chat, so you can watch it or stop it. If a check fails, nothing is pushed and the agent says so there.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {choosing ? (
            <>
              <Button variant="outline" onClick={() => onApply("replace")}>
                <T>Start fresh</T>
              </Button>
              <Button onClick={() => onApply("add")}>
                <T>Add to my pending review</T>
              </Button>
            </>
          ) : (
            <Button onClick={() => onApply()}>
              {reviewer
                ? gt`Prepare review`
                : gt({ context: "verb, applies review findings" })`Apply`}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

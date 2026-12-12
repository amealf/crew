import { useRef, useState } from "react";
import { FileTextIcon, FolderInputIcon, ImageIcon, PaperclipIcon, XIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useI18n } from "~/i18n";
import {
  createLocalPathDraft,
  formatAttachmentSize,
  MAX_ATTACHMENTS,
  readFilesAsAttachmentDrafts,
} from "~/lib/attachments";
import { cn } from "~/lib/utils";
import type { AttachmentDraft } from "~/types/crew";

export function AttachmentDraftChips({
  drafts,
  disabled = false,
  onRemove,
  className,
}: {
  drafts: AttachmentDraft[];
  disabled?: boolean;
  onRemove: (id: string) => void;
  className?: string;
}) {
  const { t } = useI18n();
  if (!drafts.length) return null;

  return (
    <div
      data-attachment-chips
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {drafts.map((item) => {
        const sizeLabel = formatAttachmentSize(item.size);
        return (
          <div
            key={item.id}
            data-attachment-chip={item.kind}
            title={item.path ? `${item.name} (${item.path})` : item.name}
            className="inline-flex max-w-[230px] items-center gap-1.5 rounded-lg border border-border/80 bg-secondary/50 py-1 pr-1 pl-1.5 text-xs text-foreground"
          >
            {item.kind === "image" && item.previewUrl ? (
              <img
                src={item.previewUrl}
                alt={item.name}
                className="size-6 shrink-0 rounded object-cover"
              />
            ) : item.kind === "image" ? (
              <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate font-medium">{item.name}</div>
              {sizeLabel ? (
                <div className="text-[10.5px] text-muted-foreground">{sizeLabel}</div>
              ) : item.path ? (
                <div className="truncate font-mono text-[10px] text-muted-foreground">
                  {t("attach.localPathTag")}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              disabled={disabled}
              aria-label={t("attach.removeAria", { name: item.name })}
              onClick={() => onRemove(item.id)}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function AttachmentControls({
  count,
  disabled = false,
  onAddDrafts,
  onError,
}: {
  count: number;
  disabled?: boolean;
  onAddDrafts: (next: AttachmentDraft[]) => void;
  onError?: (msg: string) => void;
}) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pathOpen, setPathOpen] = useState(false);
  const [localPath, setLocalPath] = useState("");
  const atLimit = count >= MAX_ATTACHMENTS;

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files?.length) return;
    const { drafts, error } = await readFilesAsAttachmentDrafts(files, count);
    if (drafts.length) onAddDrafts(drafts);
    if (error === "MAX_COUNT") onError?.(t("attach.errMaxCount", { max: MAX_ATTACHMENTS }));
    else if (error === "MAX_SIZE") onError?.(t("attach.errMaxSize"));
  };

  const handleConfirmPath = () => {
    const draft = createLocalPathDraft(localPath);
    if (!draft) return;
    if (atLimit) {
      onError?.(t("attach.errMaxCount", { max: MAX_ATTACHMENTS }));
      return;
    }
    onAddDrafts([draft]);
    setLocalPath("");
    setPathOpen(false);
  };

  return (
    <div className="inline-flex items-center gap-1">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files);
          e.target.value = "";
        }}
      />

      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-attach-file-btn
              disabled={disabled || atLimit}
              aria-label={t("attach.pickBtnAria")}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-transparent px-2 text-xs font-medium text-muted-foreground transition-colors hover:border-foreground/22 hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
            />
          }
        >
          <PaperclipIcon className="size-3.5 shrink-0" />
          <span>{t("attach.pickBtnLabel")}</span>
        </TooltipTrigger>
        <TooltipPopup side="top" align="start">
          {t("attach.pickTooltip")}
        </TooltipPopup>
      </Tooltip>

      <Popover open={pathOpen} onOpenChange={setPathOpen}>
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-attach-path-btn
                    disabled={disabled || atLimit}
                    aria-label={t("attach.pathBtnAria")}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border/80 bg-transparent text-muted-foreground transition-colors hover:border-foreground/22 hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
                  />
                }
              >
                <FolderInputIcon className="size-3.5 shrink-0" />
              </PopoverTrigger>
            }
          />
          <TooltipPopup side="top" align="start">
            {t("attach.pathTooltip")}
          </TooltipPopup>
        </Tooltip>
        <PopoverPopup side="top" align="start" className="w-80 p-2.5">
          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground">{t("attach.pathPopoverTitle")}</div>
            <div className="flex items-center gap-1.5">
              <Input
                size="sm"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleConfirmPath();
                  }
                }}
                placeholder={t("attach.pathPlaceholder")}
                className="flex-1 font-mono text-xs"
              />
              <Button
                type="button"
                size="xs"
                disabled={!localPath.trim()}
                onClick={handleConfirmPath}
              >
                {t("attach.pathAddBtn")}
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

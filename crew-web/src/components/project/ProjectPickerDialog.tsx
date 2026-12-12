import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useI18n } from "~/i18n";
import { useCrewStore } from "~/runtime/store";
import { FolderBrowserView, useFolderBrowser } from "./FolderInspectControl";

export function ProjectPickerDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const metaCwd = useCrewStore((s) => s.meta?.cwd ?? "");

  const browser = useFolderBrowser({
    open,
    initialPath: metaCwd,
    onProjectReady: () => onOpenChange(false),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("picker.title")}</DialogTitle>
          <DialogDescription>{t("picker.desc")}</DialogDescription>
        </DialogHeader>

        <DialogPanel className="max-h-[72vh]">
          <FolderBrowserView controller={browser} />
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={browser.busy}
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!browser.canConfirm}
            onClick={() => void browser.confirmSelection()}
          >
            {t("folder.selectFolderBtn")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

// Hook-free export buttons (Req 8.1, 8.4). App builds the CSV from local
// values and downloads it; nothing here touches the network.
import { TOUCH_TARGET } from './touch-target';

export const EXPORT_BOARD_LABEL = 'Export board CSV';
export const EXPORT_LOG_LABEL = 'Export delivery log CSV';

export interface ExportButtonsProps {
  readonly onExportBoard: () => void;
  readonly onExportLog: () => void;
}

export function ExportButtons({ onExportBoard, onExportLog }: ExportButtonsProps) {
  return (
    <section className="exports" aria-labelledby="exports-heading">
      <h2 id="exports-heading">Export</h2>
      <button type="button" onClick={onExportBoard} style={TOUCH_TARGET}>
        {EXPORT_BOARD_LABEL}
      </button>
      <button type="button" onClick={onExportLog} style={TOUCH_TARGET}>
        {EXPORT_LOG_LABEL}
      </button>
    </section>
  );
}

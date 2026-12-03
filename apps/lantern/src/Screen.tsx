// Hook-free single screen (Req 11.1): header, add-need form, Needs_Board,
// Delivery_Log and export buttons. No routing, no spinner, and no overlay or
// disabled state tied to the connection.
import { AddNeedForm, type AddNeedFormProps } from './AddNeedForm';
import { Board, type BoardProps } from './Board';
import { DeliveryLog, type DeliveryLogProps } from './DeliveryLog';
import { ExportButtons, type ExportButtonsProps } from './ExportButtons';
import { Header, type HeaderProps } from './Header';

export interface ScreenProps {
  readonly header: HeaderProps;
  readonly addNeed: AddNeedFormProps;
  readonly board: BoardProps;
  readonly log: DeliveryLogProps;
  readonly exports: ExportButtonsProps;
}

export function Screen({ header, addNeed, board, log, exports }: ScreenProps) {
  return (
    <div className="lantern">
      <Header {...header} />
      <main>
        <Board {...board} />
        <AddNeedForm {...addNeed} />
        <DeliveryLog {...log} />
        <ExportButtons {...exports} />
      </main>
    </div>
  );
}

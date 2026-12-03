// The one Lantern component that calls the service-worker register hook. It
// shows a plain banner when a new version is waiting (Req 10.4). It is not a
// modal and never blocks editing.
import { useRegisterSW } from 'virtual:pwa-register/react';
import { TOUCH_TARGET } from './touch-target';

export function UpdateNotice() {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  if (!needRefresh) return null;

  return (
    <div role="status" className="update-notice">
      <span>A new version of Lantern is ready.</span>{' '}
      <button
        type="button"
        style={TOUCH_TARGET}
        onClick={() => {
          // The boolean is ignored in this plugin version. The call tells the
          // waiting worker to take over, and the page reloads when that worker
          // becomes active.
          void updateServiceWorker(true);
        }}
      >
        Reload to update
      </button>
    </div>
  );
}

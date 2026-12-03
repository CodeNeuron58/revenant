// Every button, input and select carries this style so its touch target is
// at least 44 by 44 CSS pixels (Req 11.3), visible on the element itself.
import type { CSSProperties } from 'react';

export const TOUCH_TARGET: Readonly<CSSProperties> = Object.freeze({ minWidth: 44, minHeight: 44 });

// 測試共用：受測網站的根目錄。
// SITE_ROOT 可指定其他 checkout，例如修正前的版本，以確認測試能偵測錯誤。
import path from 'node:path';

export const SITE_ROOT = path.resolve(process.env.SITE_ROOT || path.join(import.meta.dirname, '..', '..'));

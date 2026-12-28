import { CREDIT } from './credit.js';

// Buttons that stay under the message box, so nobody has to type commands.
export const UPLOAD = '📤 رفع حضور';
export const LECTURES = '📚 محاضراتي';
export const TEMPLATE = '📄 قالب اكسل';
export const EXPORT = '📥 السجل الكامل';
export const REPORT = '📊 تقرير الغياب';
export const HELP = '❓ مساعدة';
export const ACCOUNT = '👤 حسابي';
export const ADMIN = '🛠 الإدارة';

export const BASIC = [[UPLOAD], [LECTURES, TEMPLATE], [EXPORT, REPORT], [HELP]];
export const HOSTED = [[UPLOAD], [LECTURES, TEMPLATE], [EXPORT, REPORT], [ACCOUNT, HELP]];
export const HOSTED_ADMIN = [...HOSTED, [ADMIN]];

export const HELP_TEXT = [
  `${UPLOAD}: دزلي ملف الاكسل، وأني أنشئ المحاضرة أو أعدلها. ما يتغير شي بالموقع قبل ما توافق.`,
  '',
  'الملف يكون واحد من اثنين:',
  '• محاضرة وحدة: رقم الملف، الاسم، الحالة (حاضر أو غائب أو مجاز).',
  '• سجل: عمود لكل يوم، عنوانه مثل «مختبر 03/12» أو «محاضرة 16/12».',
  '',
  `${TEMPLATE}: ملف جاهز بأسماء طلاب مادتك، بس تغير الحالة وتدزه.`,
  `${LECTURES}: محاضراتك وأعدادها. اضغط على وحدة حتى تعدل طالب واحد أو تدزلها ملف.`,
  `${EXPORT}: كل محاضرات المادة بملف اكسل واحد.`,
  `${REPORT}: الطلاب حسب عدد غياباتهم.`,
  '',
  CREDIT,
].join('\n');

export const sendWithMenu = (telegram, chatId, text, rows) =>
  telegram.call('sendMessage', {
    chat_id: chatId,
    text,
    reply_markup: { keyboard: rows.map((r) => r.map((t) => ({ text: t }))), resize_keyboard: true, is_persistent: true },
  });

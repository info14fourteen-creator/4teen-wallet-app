import type { AppLanguageCode } from './index';

const keys = [
  'App icon', 'Choose the icon shown on your home screen.', 'App icon changed.',
  'Unable to change the app icon.', 'App icon selection is unavailable on this device.',
  'Current app icon', 'Classic', 'black', 'graphite', 'petrol', 'indigo', 'plum',
  'porcelain', 'champagne', 'glacier', 'sage', 'lilac',
] as const;

export type AppIconCopyKey = typeof keys[number];
type LabelsFor<T extends readonly unknown[]> = { readonly [K in keyof T]: string };
type LabelList = LabelsFor<typeof keys>;
function labels(values: LabelList) {
  return Object.fromEntries(keys.map((key, i) => [key, values[i]])) as Record<AppIconCopyKey, string>;
}

export const appIconCopy = {
  en: labels(['App icon', 'Choose the icon shown on your home screen.', 'App icon changed.', 'Unable to change the app icon.', 'App icon selection is unavailable on this device.', 'Current app icon', 'Classic', 'Black', 'Graphite', 'Petrol', 'Indigo', 'Plum', 'Porcelain', 'Champagne', 'Glacier', 'Sage', 'Lilac']),
  ru: labels(['Иконка приложения', 'Выберите иконку для главного экрана.', 'Иконка приложения изменена.', 'Не удалось изменить иконку приложения.', 'На этом устройстве нельзя изменить иконку приложения.', 'Текущая иконка', 'Классическая', 'Чёрная', 'Графит', 'Петроль', 'Индиго', 'Слива', 'Фарфор', 'Шампань', 'Ледник', 'Шалфей', 'Сирень']),
  uz: labels(['Ilova belgisi', 'Bosh ekranda ko‘rinadigan belgini tanlang.', 'Ilova belgisi o‘zgartirildi.', 'Ilova belgisini o‘zgartirib bo‘lmadi.', 'Bu qurilmada ilova belgisini o‘zgartirib bo‘lmaydi.', 'Joriy ilova belgisi', 'Klassik', 'Qora', 'Grafit', 'To‘q ko‘k-yashil', 'Indigo', 'Olxo‘ri', 'Chinni', 'Shampan', 'Muzlik', 'Marmarak', 'Nilufar rang']),
  tr: labels(['Uygulama simgesi', 'Ana ekranda görünecek simgeyi seçin.', 'Uygulama simgesi değiştirildi.', 'Uygulama simgesi değiştirilemedi.', 'Bu cihazda uygulama simgesi değiştirilemiyor.', 'Geçerli uygulama simgesi', 'Klasik', 'Siyah', 'Grafit', 'Petrol mavisi', 'Çivit', 'Erik', 'Porselen', 'Şampanya', 'Buzul', 'Adaçayı', 'Leylak']),
  de: labels(['App-Symbol', 'Wähle das Symbol für deinen Startbildschirm.', 'App-Symbol geändert.', 'Das App-Symbol konnte nicht geändert werden.', 'Auf diesem Gerät lässt sich das App-Symbol nicht ändern.', 'Aktuelles App-Symbol', 'Klassisch', 'Schwarz', 'Graphit', 'Petrol', 'Indigo', 'Pflaume', 'Porzellan', 'Champagner', 'Gletscher', 'Salbei', 'Flieder']),
  fr: labels(['Icône de l’application', 'Choisissez l’icône affichée sur votre écran d’accueil.', 'Icône de l’application modifiée.', 'Impossible de modifier l’icône de l’application.', 'Le choix de l’icône n’est pas disponible sur cet appareil.', 'Icône actuelle', 'Classique', 'Noir', 'Graphite', 'Bleu pétrole', 'Indigo', 'Prune', 'Porcelaine', 'Champagne', 'Glacier', 'Sauge', 'Lilas']),
  es: labels(['Icono de la aplicación', 'Elige el icono que se muestra en la pantalla de inicio.', 'Icono de la aplicación cambiado.', 'No se pudo cambiar el icono de la aplicación.', 'Este dispositivo no permite cambiar el icono.', 'Icono actual', 'Clásico', 'Negro', 'Grafito', 'Azul petróleo', 'Índigo', 'Ciruela', 'Porcelana', 'Champán', 'Glaciar', 'Salvia', 'Lila']),
  it: labels(['Icona dell’app', 'Scegli l’icona da mostrare nella schermata Home.', 'Icona dell’app modificata.', 'Impossibile modificare l’icona dell’app.', 'Questo dispositivo non consente di cambiare l’icona.', 'Icona attuale', 'Classica', 'Nero', 'Grafite', 'Blu petrolio', 'Indaco', 'Prugna', 'Porcellana', 'Champagne', 'Ghiacciaio', 'Salvia', 'Lilla']),
  pt: labels(['Ícone do aplicativo', 'Escolha o ícone que aparece na tela inicial.', 'Ícone do aplicativo alterado.', 'Não foi possível alterar o ícone do aplicativo.', 'Não é possível escolher o ícone neste dispositivo.', 'Ícone atual', 'Clássico', 'Preto', 'Grafite', 'Azul-petróleo', 'Índigo', 'Ameixa', 'Porcelana', 'Champanhe', 'Glaciar', 'Sálvia', 'Lilás']),
  nl: labels(['App-pictogram', 'Kies het pictogram voor je beginscherm.', 'App-pictogram gewijzigd.', 'Het app-pictogram kon niet worden gewijzigd.', 'Op dit apparaat kun je het app-pictogram niet wijzigen.', 'Huidig app-pictogram', 'Klassiek', 'Zwart', 'Grafiet', 'Petrolblauw', 'Indigo', 'Pruim', 'Porselein', 'Champagne', 'Gletsjer', 'Salie', 'Sering']),
  pl: labels(['Ikona aplikacji', 'Wybierz ikonę wyświetlaną na ekranie głównym.', 'Ikona aplikacji została zmieniona.', 'Nie udało się zmienić ikony aplikacji.', 'Na tym urządzeniu nie można zmienić ikony aplikacji.', 'Bieżąca ikona', 'Klasyczna', 'Czerń', 'Grafit', 'Morski', 'Indygo', 'Śliwka', 'Porcelana', 'Szampan', 'Lodowiec', 'Szałwia', 'Bez']),
  ar: labels(['أيقونة التطبيق', 'اختر الأيقونة الظاهرة على شاشتك الرئيسية.', 'تم تغيير أيقونة التطبيق.', 'تعذّر تغيير أيقونة التطبيق.', 'لا يمكن تغيير أيقونة التطبيق على هذا الجهاز.', 'أيقونة التطبيق الحالية', 'كلاسيكي', 'أسود', 'غرافيت', 'أزرق بترولي', 'نيلي', 'برقوقي', 'خزفي', 'شمبانيا', 'جليدي', 'أخضر مريمي', 'ليلكي']),
  hi: labels(['ऐप आइकन', 'होम स्क्रीन पर दिखने वाला आइकन चुनें।', 'ऐप आइकन बदल दिया गया।', 'ऐप आइकन नहीं बदला जा सका।', 'इस डिवाइस पर ऐप आइकन नहीं बदला जा सकता।', 'वर्तमान ऐप आइकन', 'क्लासिक', 'काला', 'ग्रेफाइट', 'पेट्रोल नीला', 'इंडिगो', 'आलूबुखारा', 'चीनी मिट्टी', 'शैंपेन', 'हिमनद', 'सेज हरा', 'बकाइन']),
  ja: labels(['アプリアイコン', 'ホーム画面に表示するアイコンを選択します。', 'アプリアイコンを変更しました。', 'アプリアイコンを変更できませんでした。', 'この端末ではアプリアイコンを変更できません。', '現在のアプリアイコン', 'クラシック', 'ブラック', 'グラファイト', 'ペトロールブルー', 'インディゴ', 'プラム', 'ポーセリン', 'シャンパン', 'グレイシャー', 'セージ', 'ライラック']),
  'zh-CN': labels(['应用图标', '选择显示在主屏幕上的图标。', '应用图标已更换。', '无法更换应用图标。', '此设备不支持更换应用图标。', '当前应用图标', '经典', '黑色', '石墨灰', '深青蓝', '靛蓝', '梅紫', '瓷白', '香槟金', '冰川蓝', '鼠尾草绿', '丁香紫']),
  ko: labels(['앱 아이콘', '홈 화면에 표시할 아이콘을 선택하세요.', '앱 아이콘이 변경되었습니다.', '앱 아이콘을 변경하지 못했습니다.', '이 기기에서는 앱 아이콘을 변경할 수 없습니다.', '현재 앱 아이콘', '클래식', '블랙', '그래파이트', '페트롤 블루', '인디고', '플럼', '포슬린', '샴페인', '글레이셔', '세이지', '라일락']),
} satisfies Record<AppLanguageCode, Record<AppIconCopyKey, string>>;

export function getAppIconCopy(language: AppLanguageCode, key: string) {
  return Object.prototype.hasOwnProperty.call(appIconCopy[language], key)
    ? appIconCopy[language][key as AppIconCopyKey] : undefined;
}

/* ===== Фильтр мата и оскорблений: 1000+ вариантов ===== */
/* Основы × окончания × обфускации (@, *, латиница, транслит, пробелы/точки, регистр) */
const FILTER_BASES = [
  'хуй','хуе','хуя','хуи','пизд','пизж','бляд','блят','сука','сучк','мудак','мудач',
  'долбоеб','долбоёб','долбаеб','пидор','пидар','пидр','педик','ублюд','тварь','тварина',
  'сволоч','мраз','говн','гавн','гандон','гондон','залуп','манд','шлюх','проститут',
  'дебил','идиот','козел','козёл','дурак','дура','лох','чмо','даун','урод','подонок',
  'скотина','быдло','петух','кретин','имбецил','олигофрен','дегенерат','мерзавец','падла',
  'срань','срать','жопа','порно','ебать','ебал','ебан','ебу','ебуч','херня'
];
const FILTER_ENDINGS = [
  '','а','я','ы','и','е','у','ю','о','ом','ем','ой','ей','ий','ый','ого','его','ому','ему',
  'ую','юю','ые','ие','ых','их','ым','им','ами','ями','ах','ях','ть','ться','тся','л','ла',
  'ло','ли','ал','ала','али','н','на','но','ны','ник','щик','ок','ек','ка','ки','ку','ак','як'
];
const FILTER_LAT_LOOKALIKE = {
  'а':'a','б':'6','в':'b','г':'r','д':'d','е':'e','ё':'e','ж':'zh','з':'3','и':'u','й':'u',
  'к':'k','л':'l','м':'m','н':'h','о':'0','п':'n','р':'p','с':'c','т':'t','у':'y','ф':'f',
  'х':'x','ц':'c','ч':'4','ш':'w','щ':'w','ы':'bi','ь':'b','э':'e','ю':'u','я':'r'
};
const FILTER_TRANSLIT = {
  'а':'a','б':'b','в':'v','г':'g','д':'d','е':'e','ё':'e','ж':'zh','з':'z','и':'i','й':'y',
  'к':'k','л':'l','м':'m','н':'n','о':'o','п':'p','р':'r','с':'s','т':'t','у':'u','ф':'f',
  'х':'h','ц':'ts','ч':'ch','ш':'sh','щ':'sch','ъ':'','ы':'y','ь':'','э':'e','ю':'yu','я':'ya'
};
function filterTranslit(word) { return Array.from(word).map(ch => FILTER_TRANSLIT[ch] !== undefined ? FILTER_TRANSLIT[ch] : ch).join(''); }
function filterLookalike(word) { return Array.from(word).map(ch => FILTER_LAT_LOOKALIKE[ch] !== undefined ? FILTER_LAT_LOOKALIKE[ch] : ch).join(''); }
function filterStarMask(word) {
  const chars = Array.from(word);
  return chars.map((ch, i) => (i > 0 && i < chars.length - 1 && 'аеиоуя'.indexOf(ch) >= 0) ? '*' : ch).join('');
}
function generateBadVariants() {
  const set = new Set();
  for (const base of FILTER_BASES) {
    for (const end of FILTER_ENDINGS) {
      const word = base + end;
      if (word.length < 3) continue;
      const forms = [
        word, word.toUpperCase(), word.charAt(0).toUpperCase() + word.slice(1),
        Array.from(word).join(' '), Array.from(word).join('.'),
        filterStarMask(word), filterLookalike(word),
        filterTranslit(word), filterTranslit(word).toUpperCase(),
        '@' + word.slice(1), word.slice(0, 1) + '*' + word.slice(2)
      ];
      for (const form of forms) if (form && form.length >= 3) set.add(form);
      if (set.size >= 6000) break;
    }
    if (set.size >= 6000) break;
  }
  return Array.from(set);
}
const BAD_VARIANTS = generateBadVariants();
const BAD_VARIANTS_SET = new Set(BAD_VARIANTS.map(v => v.toLowerCase().replace(/[\s.*@_\-`'|]/g, '').replace(/ё/g, 'е')));

const FILTER_CLASSES = {
  'а':'[аa@]','б':'[бb6]','в':'[вb]','г':'[гgr]','д':'[дd]','е':'[еёe]','ё':'[ёеe]',
  'ж':'[жj]','з':'[зz3]','и':'[иi1]','й':'[йuyi]','к':'[кk]','л':'[лl]','м':'[мm]',
  'н':'[нhn]','о':'[оo0]','п':'[пpn]','р':'[рpr]','с':'[сcs$]','т':'[тt]','у':'[уuy]',
  'ф':'[фf]','х':'[хxh]','ц':'[цc]','ч':'[ч4]','ш':'[шsw]','щ':'[щsw]','ъ':'[ъb]',
  'ы':'[ыbi]','ь':'[ьb]','э':'[эe]','ю':'[юuy]','я':'[яyr]'
};
const FILTER_GAP = '[\\s.*@_\\-`\'|]{0,4}';
const FILTER_BEFORE = '(?<![а-яёa-z0-9])';
const FILTER_AFTER = '(?![а-яёa-z0-9])';
function filterWord(word, optionalIndexes) {
  const chars = Array.from(word);
  return chars.map((ch, i) => {
    const cls = FILTER_CLASSES[ch] || ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const canOmit = optionalIndexes && optionalIndexes.indexOf(i) >= 0 && i < chars.length - 1;
    return cls + (canOmit ? '?' : '');
  }).join(FILTER_GAP);
}
function filterLatin(word) {
  return Array.from(word).map(ch => '[' + ch + ch.toUpperCase() + ']').join(FILTER_GAP);
}
const FILTER_PATTERNS = [];
function fp(re) { FILTER_PATTERNS.push(re); }
/* Маты без границ слова — ловят приставки (нахуй, заебать, распиздяй) */
fp(filterWord('хуй', [1]));
fp(filterWord('хуе'));
fp(filterWord('хуя'));
fp(filterWord('хуи'));
fp(filterWord('хуйня', [1]));
fp(filterWord('пизд', [1]));
fp(filterWord('пизж', [1]));
/* Бля-семейство: отдельно слово «бля» и формы с мягким знаком/т/д */
fp(FILTER_BEFORE + filterWord('бля') + FILTER_AFTER);
fp(filterWord('блять', [1, 2, 4]));
fp(filterWord('блядь', [1, 2, 4]));
fp(filterWord('бляд'));
fp(filterWord('блят'));
/* Еба-семейство: с приставками и границей перед ними */
const EBA_PREFIX = '(?:(?:на|за|по|вы|от|до|у|при|пере|про|под|раз|об|о|с)' + FILTER_GAP + ')?';
['ебать','ебан','ебал','ебуч','ебля','ебли','ебет','ебут'].forEach(w => {
  const opt = w === 'ебать' || w === 'ебан' || w === 'ебал' || w === 'ебуч' ? [1] : [1];
  fp(FILTER_BEFORE + EBA_PREFIX + filterWord(w, opt));
});
['заеб','наеб','уеб','выеб','отъеб','подъеб','проеб','разъеб'].forEach(w => {
  fp(FILTER_BEFORE + filterWord(w, [1, 2]));
});
/* Сука / сучка */
fp(FILTER_BEFORE + filterWord('сук') + '(?:[аиеуой]|ин[а-яё]*|ам|ами|ах)?' + FILTER_AFTER);
fp(FILTER_BEFORE + filterWord('сука', [1]) + FILTER_AFTER);
fp(FILTER_BEFORE + filterWord('суч'));
fp(FILTER_BEFORE + filterWord('сучка', [1]) + FILTER_AFTER);
/* Оскорбления */
const BOUNDED_STEMS = [
  ['мудак'], ['мудач'], ['мудил'], ['мудозвон'],
  ['долбоеб', [4]], ['долбоёб', [4]], ['долбаеб', [4]],
  ['пидор'], ['пидар'], ['пидр'], ['педик'], ['пидорас'],
  ['ублюд'], ['твар'], ['сволоч'], ['мраз'], ['говн'], ['гавн'],
  ['гандон'], ['гондон'], ['залуп'], ['шлюх'], ['проститут'],
  ['дебил', [1]], ['идиот', [1]], ['кретин', [2]], ['имбецил'], ['олигофрен'], ['дегенерат'],
  ['мерзав'], ['падл'], ['козел'], ['козёл'], ['козлин'],
  ['дурак'], ['дурач'], ['дурень'],
  ['чмо'], ['урод'], ['подон'], ['скотин'], ['быдл'], ['петух'],
  ['сран'], ['срат'], ['жоп'], ['порн'], ['херн']
];
BOUNDED_STEMS.forEach(item => {
  const word = item[0], opt = item[1];
  if (word === 'манда') return;
  fp(FILTER_BEFORE + filterWord(word, opt));
});
/* Манда — только с окончанием и границей, чтобы не ловить «мандарин» */
fp(FILTER_BEFORE + filterWord('манд', [1]) + '(?:а|ы|у|ой|е|ам|ами|ах)?' + FILTER_AFTER);
/* Лох — строго отдельным словом, чтобы не ловить «плохо» */
fp(FILTER_BEFORE + filterWord('лох') + '(?:а|у|ом|и|ов|ам|ами|ах)?' + FILTER_AFTER);
fp(FILTER_BEFORE + filterWord('лошар'));
/* Даун — отдельным словом/формами */
fp(FILTER_BEFORE + filterWord('даун') + '(?:а|у|ом|ы|ов)?' + FILTER_AFTER);
/* Скот — отдельно от «скотч» */
fp(FILTER_BEFORE + filterWord('скот') + '(?:ы|а|у|ом|ам|ами|ах)?' + FILTER_AFTER);
/* Транслит: blyat/blyad/blya и латинские маты */
['blyat', 'blyad', 'blya'].forEach(w => fp(FILTER_BEFORE + filterLatin(w) + FILTER_AFTER));
['fuck', 'shit', 'bitch', 'asshole', 'cunt', 'dick', 'whore', 'slut', 'faggot', 'nigger'].forEach(w => {
  fp('(?<![a-z])' + filterLatin(w) + '(?![a-z])');
});
const BAD_FILTER_REGEX = new RegExp(FILTER_PATTERNS.join('|'), 'i');
function filterCollapseRepeats(text) {
  return text.replace(/([а-яёa-z])\1+/gi, '$1');
}
function isBadText(text) {
  const raw = String(text == null ? '' : text).toLowerCase();
  if (!raw.trim()) return false;
  if (BAD_FILTER_REGEX.test(raw)) return true;
  const collapsed = filterCollapseRepeats(raw);
  if (collapsed !== raw && BAD_FILTER_REGEX.test(collapsed)) return true;
  const compact = raw.replace(/[\s.*@_\-`'|]+/g, '').replace(/ё/g, 'е');
  if (BAD_VARIANTS_SET.has(compact)) return true;
  return false;
}
if (typeof window !== 'undefined') {
  window.__RP_FILTER = { variants: BAD_VARIANTS.length, isBadText: isBadText };
}

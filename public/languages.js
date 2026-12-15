/* The languages the game can play: English plus the 22 languages of India's Eighth Schedule.
   Used by app.js in the browser, by tools/prepare-clips.mjs (to turn folder names into codes) and by the tests.
   "folder" is the name used on the recordings' folders (Hindi_Ref, Hindi_Gen...), "aliases" other spellings seen there; "native" is how the language
   writes its own name. A clip's `lang` in manifest.json is one of these codes; a clip with no `lang` is English. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HoaLanguages = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT = 'en';

  const LIST = [
    { code: 'en',  name: 'English',   native: 'English',      folder: 'Ind_English' },
    { code: 'as',  name: 'Assamese',  native: 'অসমীয়া',       folder: 'Assamese' },
    { code: 'bn',  name: 'Bengali',   native: 'বাংলা',         folder: 'Bengali' },
    { code: 'brx', name: 'Bodo',      native: 'बड़ो',          folder: 'Bodo' },
    { code: 'doi', name: 'Dogri',     native: 'डोगरी',         folder: 'Dogri' },
    { code: 'gu',  name: 'Gujarati',  native: 'ગુજરાતી',       folder: 'Gujarati' },
    { code: 'hi',  name: 'Hindi',     native: 'हिन्दी',         folder: 'Hindi' },
    { code: 'kn',  name: 'Kannada',   native: 'ಕನ್ನಡ',         folder: 'Kannada' },
    { code: 'ks',  name: 'Kashmiri',  native: 'کٲشُر',         folder: 'Kashmiri' },
    { code: 'kok', name: 'Konkani',   native: 'कोंकणी',        folder: 'Konkani' },
    { code: 'mai', name: 'Maithili',  native: 'मैथिली',        folder: 'Maithili' },
    { code: 'ml',  name: 'Malayalam', native: 'മലയാളം',       folder: 'Malayalam' },
    { code: 'mni', name: 'Manipuri',  native: 'মৈতৈলোন্',       folder: 'Manipuri' },
    { code: 'mr',  name: 'Marathi',   native: 'मराठी',         folder: 'Marathi' },
    { code: 'ne',  name: 'Nepali',    native: 'नेपाली',        folder: 'Nepali' },
    { code: 'or',  name: 'Odia',      native: 'ଓଡ଼ିଆ',         folder: 'Odia' },
    { code: 'pa',  name: 'Punjabi',   native: 'ਪੰਜਾਬੀ',        folder: 'Punjabi' },
    { code: 'sa',  name: 'Sanskrit',  native: 'संस्कृतम्',      folder: 'Sanskrit' },
    { code: 'sat', name: 'Santali',   native: 'ᱥᱟᱱᱛᱟᱲᱤ',       folder: 'Santali', aliases: ['Santhali'] },
    { code: 'sd',  name: 'Sindhi',    native: 'سنڌي',          folder: 'Sindhi' },
    { code: 'ta',  name: 'Tamil',     native: 'தமிழ்',          folder: 'Tamil' },
    { code: 'te',  name: 'Telugu',    native: 'తెలుగు',        folder: 'Telugu' },
    { code: 'ur',  name: 'Urdu',      native: 'اردو',          folder: 'Urdu' },
  ];

  const BY_CODE = new Map(LIST.map((l) => [l.code, l]));

  // A clip's language code; clips recorded before languages existed are English.
  function langOf(clip) { return (clip && clip.lang) || DEFAULT; }

  // The language for a code (or a stand-in with the code as its name, for a code we don't know).
  function info(code) { return BY_CODE.get(code) || { code, name: code, native: code, folder: code }; }

  // The code for a recordings folder such as "Hindi_Ref" or "Ind_English_Gen"; null if it isn't one of ours.
  function codeForFolder(name) {
    const base = String(name).replace(/[_\s-]*(ref|gen|human|tts|ai)$/i, '').toLowerCase();
    const hit = LIST.find((l) => [l.folder, l.name].concat(l.aliases || []).some((n) => n.toLowerCase() === base));
    return hit ? hit.code : null;
  }

  return { LIST, DEFAULT, langOf, info, codeForFolder, isCode: (c) => BY_CODE.has(c) };
});

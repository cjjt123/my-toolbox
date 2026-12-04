'use strict';
// Languages offered in the pickers: ones Whisper recognises well and an 8B model translates well.
const LANGUAGES = [
  ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'],
  ['pt', 'Portuguese'], ['nl', 'Dutch'], ['pl', 'Polish'], ['sv', 'Swedish'], ['no', 'Norwegian'],
  ['da', 'Danish'], ['fi', 'Finnish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['cs', 'Czech'],
  ['tr', 'Turkish'], ['el', 'Greek'], ['ar', 'Arabic'], ['he', 'Hebrew'], ['hi', 'Hindi'],
  ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['vi', 'Vietnamese'], ['th', 'Thai'],
  ['id', 'Indonesian'], ['tl', 'Filipino'], ['ro', 'Romanian'], ['hu', 'Hungarian'],
];
const languageName = code => (LANGUAGES.find(l => l[0] === code) || [code, code])[1];
module.exports = { LANGUAGES, languageName };

/* つたわる英語：検索の答えが変わっていないかを確かめる（公開はされません）
   使い方： node tests/english/check.js          … sentences.txt の文を調べ、出てくる英語が合っているかを見る（数秒）
            node tests/english/check.js --all    … さらに、辞書のすべての見出しで検索が止まらないかを見る（1分ほど）
   sentences.txt の書き方： 日本語の文 => 英語に入っていてほしい言葉（正規表現）   # で始まる行はメモ */
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../../english/index.html'), 'utf8');
const code = html.slice(html.indexOf('<script id="appScript">') + '<script id="appScript">'.length, html.lastIndexOf('</script>'));
const end = code.indexOf('const LS = {');            // ここから先は画面の部分なので使わない
if (end < 0) throw new Error('index.html の作りが変わったようです（const LS = { が見つかりません）');
const app = new Function(code.slice(0, end) + '\nreturn { findAnswer, answerEnglish, breakIntoWords, kindOf, engine, PHRASES };')();

function shown(q) {      // 画面のいちばん上に出る英語
  const r = app.findAnswer(q), en = app.answerEnglish(r);
  if (r.exact && app.kindOf(r.exact) === 'reply' && !/[ぁ-んァ-ヶ一-龠]/.test(q)) en.push(r.exact.natural.en, r.exact.school.en);
  if (r.reply) en.push(r.reply.natural.en, r.reply.school.en);
  if (en.length) return en.join(' / ');
  const w = app.breakIntoWords(r.asked || q);
  return w.length === 1 ? [w[0].en, w[0].natural].filter(Boolean).join(' / ') : '';
}

const rows = fs.readFileSync(path.join(__dirname, 'sentences.txt'), 'utf8').split('\n').filter(l => l && l[0] !== '#').map(l => l.split(' => '));
let bad = 0;
for (const [q, want] of rows) {
  let en = ''; try { en = shown(q); } catch (e) { en = 'エラー: ' + e.message; }
  if (!new RegExp(want, 'i').test(en)) { bad++; console.log('✗ ' + q + '\n    出た英語: ' + (en || '（なし）') + '\n    ほしい言葉: ' + want); }
}
console.log('文 ' + rows.length + ' 件のうち、合っていないもの ' + bad + ' 件');

if (process.argv.includes('--all')) {
  let n = 0, down = 0;
  for (const w of app.engine().WORDS) for (const q of [w.ja, w.en, w.natural].concat(w.alt || [])) {
    if (!q) continue; n++;
    try { shown(q); } catch (e) { down++; if (down <= 10) console.log('止まった: ' + q + '  ' + e.message); }
  }
  console.log('見出し ' + n + ' 件のうち、止まったもの ' + down + ' 件'); bad += down;
}
process.exitCode = bad ? 1 : 0;

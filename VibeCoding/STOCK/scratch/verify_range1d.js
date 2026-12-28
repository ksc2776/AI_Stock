const https = require('https');
// range=1d 기준으로 반도체 테마 5종목 최종 검증
const tickers = ['NVDA', 'AMD', 'AVGO', 'QCOM', 'ASML'];
let done = 0;
tickers.forEach(sym => {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + sym + '?interval=1d&range=1d';
  const opts = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept': 'application/json',
      'Referer': 'https://finance.yahoo.com/',
    }
  };
  https.get(url, opts, (res) => {
    let d = '';
    res.on('data', c => d += c);
    res.on('end', () => {
      const j = JSON.parse(d);
      const meta = j.chart.result[0].meta;
      const prev = meta.chartPreviousClose;
      const price = meta.regularMarketPrice;
      const chg = prev ? (price - prev) : 0;
      const pct = prev ? (chg / prev * 100) : 0;
      console.log(sym.padEnd(6), ('$' + price.toFixed(2)).padEnd(12), (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', '  (prevClose: $' + (prev || '?') + ')');
      done++;
      if (done === tickers.length) console.log('\n✅ 완료 - range=1d 기준 전일 종가 사용');
    });
  }).on('error', e => { console.error(sym, e.message); done++; });
});

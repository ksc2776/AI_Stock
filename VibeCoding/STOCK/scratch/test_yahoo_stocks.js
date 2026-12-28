const https = require('https');
const tickers = ['NVDA','AMD','AVGO','QCOM','ASML'];
let done = 0;
tickers.forEach(sym => {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + sym + '?interval=1d&range=5d';
  const opts = {headers:{'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36','Accept':'application/json','Referer':'https://finance.yahoo.com/'}};
  https.get(url, opts, (res) => {
    let d = '';
    res.on('data', c => d += c);
    res.on('end', () => {
      try {
        const j = JSON.parse(d);
        const m = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
        if (m) {
          const prev = m.previousClose || m.chartPreviousClose;
          const chg = m.regularMarketPrice - (prev || m.regularMarketPrice);
          const pct = prev ? (chg / prev * 100) : 0;
          console.log(sym, '$' + m.regularMarketPrice.toFixed(2), (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%', 'prev:$' + (prev || '?'));
        } else {
          console.log(sym, 'no meta - status', res.statusCode);
        }
      } catch(e) {
        console.error(sym, 'err', e.message, d.slice(0, 100));
      }
      done++;
      if (done === tickers.length) console.log('-- done --');
    });
  }).on('error', e => { console.error(sym, 'req err', e.message); done++; });
});

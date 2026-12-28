const https = require('https');
// All 10 GICS themes tickers
const allTickers = ['NVDA','AMD','AVGO','QCOM','ASML','MSFT','GOOGL','META','AMZN','PLTR','ORCL','EQIX','TSLA','UBER','APTV','CRM','NOW','ADBE','WDAY','SNOW','CRWD','PANW','FTNT','ZS','NET','SHOP','V','MA','PYPL','NFLX','DIS','SPOT','ROKU','ROK','SYM','ISRG','PTC','EMR','CSCO','ANET','VRT','APH','COHR'];

let done = 0;
const results = {};

allTickers.forEach(sym => {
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
          results[sym] = { price: m.regularMarketPrice, changePercent: pct, prev };
        } else {
          results[sym] = { error: 'no meta', status: res.statusCode };
        }
      } catch(e) {
        results[sym] = { error: e.message };
      }
      done++;
      if (done === allTickers.length) {
        console.log('=== All GICS Theme Stocks (Yahoo Finance Live) ===');
        Object.entries(results).sort(([a],[b])=>a.localeCompare(b)).forEach(([sym, r]) => {
          if (r.error) {
            console.log(sym.padEnd(6), 'ERROR:', r.error);
          } else {
            console.log(sym.padEnd(6), ('$'+r.price.toFixed(2)).padEnd(12), (r.changePercent >= 0 ? '+' : '') + r.changePercent.toFixed(2) + '%');
          }
        });
      }
    });
  }).on('error', e => { results[sym] = { error: e.message }; done++; });
});

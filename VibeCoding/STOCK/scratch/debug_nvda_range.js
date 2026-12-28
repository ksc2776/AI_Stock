const https = require('https');
// range=1d vs range=2d 비교
['1d', '2d', '5d'].forEach(range => {
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?interval=1d&range=' + range;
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
      const prev = meta.chartPreviousClose || meta.previousClose;
      const price = meta.regularMarketPrice;
      const pct = prev ? ((price - prev) / prev * 100) : 0;
      console.log('[range=' + range + '] price=$' + price + ', chartPreviousClose=$' + meta.chartPreviousClose + ', calc%=' + pct.toFixed(2) + '%');
    });
  }).on('error', e => console.error(range, e.message));
});

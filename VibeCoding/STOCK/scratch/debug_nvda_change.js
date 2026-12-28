const https = require('https');
// range=5d 시 meta 필드 전체 확인
const url = 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?interval=1d&range=5d';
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
    console.log('=== NVDA meta fields ===');
    console.log('regularMarketPrice      :', meta.regularMarketPrice);
    console.log('regularMarketChange     :', meta.regularMarketChange);
    console.log('regularMarketChangePercent:', meta.regularMarketChangePercent);
    console.log('previousClose           :', meta.previousClose);
    console.log('chartPreviousClose      :', meta.chartPreviousClose);
    console.log('regularMarketPreviousClose:', meta.regularMarketPreviousClose);
    console.log('');
    console.log('=== 우리 코드 계산 방식 (버그) ===');
    const prev = meta.previousClose || meta.chartPreviousClose;
    const price = meta.regularMarketPrice;
    const change = prev ? (price - prev) : 0;
    const changePercent = prev ? (change / prev * 100) : 0;
    console.log('prev used               :', prev);
    console.log('calculated change       :', change.toFixed(2));
    console.log('calculated changePercent:', changePercent.toFixed(2) + '%');
    console.log('');
    console.log('=== Yahoo Finance 직접 제공값 (정확) ===');
    console.log('regularMarketChange     :', meta.regularMarketChange?.toFixed(2));
    console.log('regularMarketChangePercent:', meta.regularMarketChangePercent?.toFixed(2) + '%');
  });
}).on('error', e => console.error(e.message));

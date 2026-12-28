const https = require('https');

function fetchPrevVolume(code) {
  return new Promise((resolve) => {
    const url = 'https://finance.naver.com/item/sise_day.naver?code=' + code;
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://finance.naver.com/',
      },
    };
    https.get(url, options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('latin1');
        const rows = body.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
        const dataRows = [];
        for (const row of rows) {
          const dateMatch = row.match(/\d{4}\.\d{2}\.\d{2}/);
          if (!dateMatch) continue;
          const spanMatches = row.match(/<span[^>]*class="tah"[^>]*>([\d,]+)<\/span>/gi) || [];
          if (spanMatches.length < 6) continue;
          const lastSpan = spanMatches[spanMatches.length - 1];
          const volMatch = lastSpan.match(/([\d,]+)/);
          if (!volMatch) continue;
          const vol = parseInt(volMatch[1].replace(/,/g, ''));
          if (vol > 0) {
            dataRows.push({ date: dateMatch[0], volume: vol });
          }
          if (dataRows.length >= 3) break;
        }
        console.log('삼성전기 일별시세 파싱 결과:', JSON.stringify(dataRows, null, 2));
        if (dataRows.length >= 2) {
          console.log('\n→ 오늘(최근영업일):', dataRows[0].date, dataRows[0].volume.toLocaleString() + '주');
          console.log('→ 전  일:', dataRows[1].date, dataRows[1].volume.toLocaleString() + '주');
          const ratio = (dataRows[0].volume / dataRows[1].volume).toFixed(4);
          console.log('→ 배  율:', ratio + '배');
        }
        resolve(dataRows);
      });
    }).on('error', (e) => {
      console.error('에러:', e.message);
      resolve([]);
    });
  });
}

fetchPrevVolume('009150');

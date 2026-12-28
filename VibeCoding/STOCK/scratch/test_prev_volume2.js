const https = require('https');

async function fetchPrevVolume(code) {
  try {
    const url = 'https://finance.naver.com/item/sise_day.naver?code=' + code;
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://finance.naver.com/',
      },
    };

    const raw = await new Promise((resolve, reject) => {
      https.get(url, options, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }).on('error', reject);
    });

    const body = raw.toString('latin1');
    const dataRows = [];

    const trPattern = /<tr[^>]*onMouseOver[^>]*>([\s\S]*?)<\/tr>/gi;
    let match;
    while ((match = trPattern.exec(body)) !== null) {
      const trContent = match[1];
      const dateMatch = trContent.match(/(\d{4}\.\d{2}\.\d{2})/);
      if (!dateMatch) continue;

      const p11Spans = trContent.match(/<span class="tah p11">([\d,]+)<\/span>/gi) || [];
      if (p11Spans.length < 4) continue;

      const lastSpan = p11Spans[p11Spans.length - 1];
      const volNumMatch = lastSpan.match(/([\d,]+)/);
      if (!volNumMatch) continue;

      const vol = parseInt(volNumMatch[1].replace(/,/g, ''), 10);
      if (vol > 0) {
        dataRows.push({ date: dateMatch[1], volume: vol });
      }
      if (dataRows.length >= 3) break;
    }

    console.log('파싱 결과:', JSON.stringify(dataRows, null, 2));
    if (dataRows.length >= 2) {
      console.log('\n✅ 성공!');
      console.log('오늘(최근영업일):', dataRows[0].date, dataRows[0].volume.toLocaleString() + '주');
      console.log('전         일:', dataRows[1].date, dataRows[1].volume.toLocaleString() + '주');
      const ratio = (dataRows[0].volume / dataRows[1].volume).toFixed(4);
      console.log('배         율:', ratio + '배');
      return { latestDate: dataRows[0].date, latestVolume: dataRows[0].volume, prevDate: dataRows[1].date, prevVolume: dataRows[1].volume };
    }
    return null;
  } catch (e) {
    console.error('실패:', e.message);
    return null;
  }
}

// 삼성전기 테스트
console.log('=== 삼성전기(009150) ===');
fetchPrevVolume('009150').then(() => {
  console.log('\n=== 삼성전자(005930) ===');
  return fetchPrevVolume('005930');
});

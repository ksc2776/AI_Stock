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

    // onMouseOver가 있는 데이터 TR들만 추출
    const trPattern = /<tr[^>]*onMouseOver[^>]*>([\s\S]*?)<\/tr>/gi;
    let match;
    while ((match = trPattern.exec(body)) !== null) {
      const trContent = match[1];

      // 날짜 추출: class="tah p10 gray03" 내부
      const dateMatch = trContent.match(/(\d{4}\.\d{2}\.\d{2})/);
      if (!dateMatch) continue;

      // 정확히 class="tah p11" (공백 없이 정확 일치) 인 span만 추출
      // red02, green02 등 추가 클래스가 없는 정확한 매치
      const exactP11 = trContent.match(/<span class="tah p11">([\d,]+)<\/span>/g) || [];
      
      // 디버그용
      console.log('날짜:', dateMatch[1], '| p11 count:', exactP11.length, '| spans:', exactP11.map(s => s.match(/([\d,]+)/)[1]));

      if (exactP11.length < 4) continue;

      // 거래량 = 마지막 (인덱스 -1)
      const lastSpan = exactP11[exactP11.length - 1];
      const volMatch = lastSpan.match(/([\d,]+)/);
      if (!volMatch) continue;

      const vol = parseInt(volMatch[1].replace(/,/g, ''), 10);
      if (vol > 0) {
        dataRows.push({ date: dateMatch[1], volume: vol });
      }
      if (dataRows.length >= 3) break;
    }

    console.log('\n최종 파싱 결과:', JSON.stringify(dataRows, null, 2));
    return dataRows;
  } catch (e) {
    console.error('실패:', e.message);
    return [];
  }
}

console.log('=== 삼성전기(009150) ===');
fetchPrevVolume('009150');

const https = require('https');

function fetchSiseDay(code) {
  return new Promise((resolve) => {
    const url = 'https://finance.naver.com/item/sise_day.naver?code=' + code;
    const options = {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://finance.naver.com/',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'ko-KR,ko;q=0.9',
      },
    };
    https.get(url, options, (res) => {
      console.log('Status:', res.statusCode);
      console.log('Content-Type:', res.headers['content-type']);
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        // EUC-KR 페이지이므로 iconv로 변환
        const raw = Buffer.concat(chunks);
        // latin1로 읽기 (EUC-KR 근사값)
        const body = raw.toString('latin1');
        // 처음 3000자 출력
        console.log('\n=== HTML 처음 3000자 ===');
        console.log(body.substring(0, 3000));
        console.log('\n=== tr 태그 수 ===');
        const rows = body.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
        console.log('tr 개수:', rows.length);
        // 처음 5개 tr 출력
        rows.slice(0, 5).forEach((r, i) => {
          console.log(`\n--- TR ${i} ---`);
          console.log(r.substring(0, 500));
        });
        resolve(body);
      });
    }).on('error', (e) => {
      console.error('에러:', e.message);
      resolve('');
    });
  });
}

fetchSiseDay('009150');

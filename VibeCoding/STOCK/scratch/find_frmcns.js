const https = require('https');
const cheerio = require('cheerio');

async function findCnsListFunction(code) {
  const url = `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://finance.naver.com/',
  };

  const html = await new Promise((resolve) => {
    https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    }).on('error', () => resolve(''));
  });

  const scriptBlocks = html.match(/<script[\s\S]*?<\/script>/gi) || [];
  for (const s of scriptBlocks) {
    if (s.includes('frmCns_List')) {
      console.log('\n--- Script with frmCns_List ---');
      console.log(s);
    }
  }
}

findCnsListFunction('373220');

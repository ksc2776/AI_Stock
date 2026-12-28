const https = require('https');
const cheerio = require('cheerio');

async function getWiseReportAllTables(code) {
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

  const $ = cheerio.load(html);
  
  $('table').each((i, el) => {
    const id = $(el).attr('id');
    console.log(`\n=== Table #${id} ===`);
    $(el).find('tr').slice(0, 15).each((j, tr) => {
      const row = $(tr).find('th, td').map((k, c) => $(c).text().trim().replace(/\s+/g, ' ')).get().join(' | ');
      if (row) console.log(`  Row ${j}: ${row}`);
    });
  });

  // 또한 AJAX 호출이나 script 내의 cTB511 생성 부분 확인
  $('script').each((i, el) => {
    const scriptText = $(el).html();
    if (scriptText && (scriptText.includes('cTB511') || scriptText.includes('frmCns_List') || scriptText.includes('GetConsensusData') || scriptText.includes('GetFData'))) {
      console.log('\n--- Script with cTB511/Consensus ---');
      console.log(scriptText.substring(0, 2000));
    }
  });
}

getWiseReportAllTables('373220');

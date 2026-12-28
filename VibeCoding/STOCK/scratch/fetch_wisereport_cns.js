const https = require('https');
const cheerio = require('cheerio');

async function getWiseReportConsensus(code) {
  // c1050001 or c1080001 or c1010001
  const urls = [
    `https://navercomp.wisereport.co.kr/v2/company/c1080001.aspx?cmp_cd=${code}`,
    `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`,
    `https://navercomp.wisereport.co.kr/v2/company/c1010001.aspx?cmp_cd=${code}`
  ];

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://finance.naver.com/',
  };

  for (const url of urls) {
    console.log(`\n=== Testing URL: ${url} ===`);
    const html = await new Promise((resolve) => {
      https.get(url, { headers }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', () => resolve(''));
    });

    const $ = cheerio.load(html);
    
    // cTB511 테이블 있는지 확인
    if ($('#cTB511').length > 0) {
      console.log('★ Found #cTB511 on', url);
      const headers = [];
      $('#cTB511 thead tr').each((i, tr) => {
        const ths = [];
        $(tr).find('th').each((j, th) => {
          ths.push($(th).text().trim().replace(/\s+/g, ' '));
        });
        headers.push(ths);
      });
      console.log('Headers:', JSON.stringify(headers, null, 2));

      const rows = [];
      $('#cTB511 tbody tr').each((i, tr) => {
        const th = $(tr).find('th').text().trim().replace(/\s+/g, ' ');
        const tds = [];
        $(tr).find('td').each((j, td) => {
          tds.push($(td).text().trim().replace(/,/g, ''));
        });
        rows.push({ th, tds });
      });
      console.log('Rows:', JSON.stringify(rows, null, 2));
      return;
    } else {
      console.log('cTB511 not found, checking all tables:');
      $('table').each((i, el) => {
        const id = $(el).attr('id');
        if (id) console.log(` - Table ID: #${id}`);
      });
    }
  }
}

getWiseReportConsensus('373220');

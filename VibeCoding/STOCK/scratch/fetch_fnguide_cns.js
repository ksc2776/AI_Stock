const https = require('https');
const cheerio = require('cheerio');

async function getFnGuideConsensusDetail(code) {
  const url = `https://comp.fnguide.com/SVO2/ASP/SVD_Consensus.asp?pGB=1&gbb=10&cID=&MenuYn=Y&ReportGB=&NewMenuID=108&stkGb=701&gicode=A${code}`;
  
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept-Language': 'ko-KR,ko;q=0.9',
  };

  const html = await new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    }).on('error', reject);
  });

  const $ = cheerio.load(html);
  
  // cTB511 테이블 파싱
  const rows = [];
  $('table#cTB511 tbody tr').each((i, tr) => {
    const year = $(tr).find('th').text().trim();
    const tds = [];
    $(tr).find('td').each((j, td) => {
      tds.push($(td).text().trim().replace(/,/g, ''));
    });
    if (year) {
      rows.push({ year, tds });
    }
  });

  console.log('=== table#cTB511 (LG에너지솔루션 연간 컨센서스) ===');
  console.log('Headers:', $('table#cTB511 thead tr').text().replace(/\s+/g, ' '));
  console.log('Rows:', JSON.stringify(rows, null, 2));
}

getFnGuideConsensusDetail('373220');

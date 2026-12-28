const https = require('https');

async function getFullScript(code) {
  const url = `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`;
  const headers = { 'User-Agent': 'Mozilla/5.0' };
  const html = await new Promise((resolve) => {
    https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  });

  // 모든 $.ajax 호출 코드 추출
  const ajaxBlocks = html.match(/\$\.ajax\(\{[\s\S]*?\}\);/gi) || [];
  ajaxBlocks.forEach((b, i) => {
    console.log(`\n=== Ajax Block ${i} ===`);
    console.log(b);
  });
}

getFullScript('373220');

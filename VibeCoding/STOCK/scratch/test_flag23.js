const https = require('https');

async function getConsensusSpecificFlags(code) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest'
  };

  for (const flag of ['2', '3']) {
    const url = `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?flag=${flag}&cmp_cd=${code}&finGubun=MAIN&frq=0&sDT=20260814&chartType=svg`;
    console.log(`\n=== Flag ${flag} ===`);
    const jsonStr = await new Promise((resolve) => {
      https.get(url, { headers }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
    });
    console.log(jsonStr.substring(0, 3000));
  }
}

getConsensusSpecificFlags('373220');

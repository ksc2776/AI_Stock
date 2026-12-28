const https = require('https');

async function getConsensusTableData(code) {
  const flags = ['1', '2', '3', '4', '5'];
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest'
  };

  for (const flag of flags) {
    const url = `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?flag=${flag}&cmp_cd=${code}&finGubun=MAIN&frq=0&sDT=20260814&chartType=svg`;
    console.log(`\n=== Testing Flag ${flag} === URL: ${url}`);
    const jsonStr = await new Promise((resolve) => {
      https.get(url, { headers }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', (e) => resolve(e.message));
    });

    try {
      const parsed = JSON.parse(jsonStr);
      console.log('Result for Flag', flag, ':', JSON.stringify(parsed, null, 2));
    } catch {
      console.log('Response for Flag', flag, ':', jsonStr.substring(0, 500));
    }
  }
}

getConsensusTableData('373220');

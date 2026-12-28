const https = require('https');

async function getAjaxData(code) {
  // c1050001_data.aspx 파라미터 조합 테스트
  // 보통 cmp_cd, fin_typ, freq_typ, encparam 등
  const urls = [
    `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?cmp_cd=${code}&fin_typ=0&freq_typ=Y`,
    `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?cmp_cd=${code}&fin_typ=4&freq_typ=Y`,
    `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?cmp_cd=${code}&grid_item=cTB511&fin_typ=0&freq_typ=Y`
  ];

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
    'X-Requested-With': 'XMLHttpRequest'
  };

  for (const u of urls) {
    console.log('\nRequesting:', u);
    const jsonStr = await new Promise((resolve) => {
      https.get(u, { headers }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', (e) => resolve(e.message));
    });

    console.log('Response Length:', jsonStr.length);
    try {
      const data = JSON.parse(jsonStr);
      console.log('Parsed JSON Keys:', Object.keys(data));
      if (data.tableData || data.JsonData || data.data) {
        console.log('Data sample:', JSON.stringify(data.tableData || data.JsonData || data.data, null, 2));
      } else {
        console.log('Full JSON snippet:', jsonStr.substring(0, 1500));
      }
      return data;
    } catch {
      console.log('Not JSON:', jsonStr.substring(0, 500));
    }
  }
}

getAjaxData('373220');

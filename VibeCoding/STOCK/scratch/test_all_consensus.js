const https = require('https');

async function fetchFnGuideConsensusRealtime(code, dateStr = '20260814') {
  const url = `https://navercomp.wisereport.co.kr/v2/company/ajax/c1050001_data.aspx?flag=2&cmp_cd=${code}&finGubun=MAIN&frq=0&sDT=${dateStr}&chartType=svg`;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': `https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd=${code}`,
    'Accept': 'application/json, text/javascript, */*; q=0.01',
  };

  return new Promise((resolve) => {
    https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        try {
          const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const rows = json.JsonData || [];
          // 최근 6개년 추출 (2023.12 ~ 2028.12)
          const targetRows = rows.filter(r => !r.YYMM.startsWith('2022'));
          const consensus = {
            years: targetRows.map(r => r.YYMM),
            revenue: targetRows.map(r => Math.round(parseFloat(r.SALES.replace(/,/g, '')) || 0)),
            operatingProfit: targetRows.map(r => Math.round(parseFloat(r.OP.replace(/,/g, '')) || 0)),
            netIncome: targetRows.map(r => Math.round(parseFloat(r.NP.replace(/,/g, '')) || 0)),
            epsList: targetRows.map(r => Math.round(parseFloat(r.EPS.replace(/,/g, '')) || 0)),
            bpsList: targetRows.map(r => Math.round(parseFloat(r.BPS.replace(/,/g, '')) || 0)),
            perList: targetRows.map(r => parseFloat(r.PER.replace(/,/g, '')) || null),
            pbrList: targetRows.map(r => parseFloat(r.PBR.replace(/,/g, '')) || null),
            roeList: targetRows.map(r => parseFloat(r.ROE.replace(/,/g, '')) || null),
          };
          resolve(consensus);
        } catch (e) {
          console.error(code, '파싱 실패:', e.message);
          resolve(null);
        }
      });
    }).on('error', () => resolve(null));
  });
}

async function testAll() {
  const codes = ['373220', '005930', '009150', '006400', '000660'];
  for (const c of codes) {
    const res = await fetchFnGuideConsensusRealtime(c);
    console.log(`\n=== [${c}] 실시간 FnGuide 컨센서스 ===`);
    console.log('Years:', res?.years);
    console.log('Revenue:', res?.revenue);
    console.log('OP:', res?.operatingProfit);
    console.log('EPS:', res?.epsList);
    console.log('ROE:', res?.roeList);
  }
}

testAll();

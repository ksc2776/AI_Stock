const https = require('https');
const cheerio = require('cheerio');

async function findAjaxUrls(code) {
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

  // ajax or .aspx or .ashx or .json 호출 경로 정규식 검색
  const ajaxMatches = html.match(/[\w\/_\.]+\.(?:aspx|ashx|json)[\w\?&=_]*/gi) || [];
  console.log('AJAX/Endpoint Matches:', Array.from(new Set(ajaxMatches)));

  // encparam, cnsv_cd, cmp_cd 관련 코드 검색
  const scriptBlocks = html.match(/<script[\s\S]*?<\/script>/gi) || [];
  for (const s of scriptBlocks) {
    if (s.includes('GetConsensus') || s.includes('cTB511') || s.includes('frmCns_List') || s.includes('ajax')) {
      console.log('\n--- Script with AJAX/cTB511 ---');
      console.log(s);
    }
  }
}

findAjaxUrls('373220');

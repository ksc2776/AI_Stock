const https = require('https');
const cheerio = require('cheerio');

async function getNaverFullFinancials(code) {
  const url = `https://finance.naver.com/item/main.naver?code=${code}`;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  };

  const raw = await new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });

  const body = raw.toString('latin1');
  const $ = cheerio.load(body);
  
  // FnGuide 링크나 다른 재무제표 iframe/링크 확인
  $('a').each((i, el) => {
    const href = $(el).attr('href');
    if (href && (href.includes('fnguide') || href.includes('coinfo') || href.includes('c1010001'))) {
      console.log('FnGuide Link:', href);
    }
  });

  // 네이버 증권의 컨센서스 데이터 테이블 파싱
  const copTable = $('div.section.cop_analysis table');
  console.log('=== 네이버 증권 기업실적분석 테이블 (373220 LG에너지솔루션) ===');
  
  const headersList = [];
  copTable.find('thead tr').eq(1).find('th').each((i, th) => {
    headersList.push($(th).text().trim().replace(/\s+/g, ''));
  });
  console.log('연도/분기 헤더:', headersList);

  copTable.find('tbody tr').each((i, tr) => {
    const rowTitle = $(tr).find('th').text().trim().replace(/\s+/g, '');
    const tds = [];
    $(tr).find('td').each((j, td) => {
      tds.push($(td).text().trim().replace(/,/g, ''));
    });
    console.log(`${rowTitle}:`, tds.slice(0, 4)); // 연간 4개년
  });
}

// 또한 네이버 금융 종목분석/컨센서스 링크 (Naver Finance / Naver Research)
async function getNaverConsensusPage(code) {
  const url = `https://finance.naver.com/item/coinfo.naver?code=${code}`;
  const headers = { 'User-Agent': 'Mozilla/5.0' };
  const html = await new Promise((resolve) => {
    https.get(url, { headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  });
  console.log('\nCoinfo page HTML snippet:');
  console.log(html.substring(0, 1000));
}

getNaverFullFinancials('373220');
getNaverConsensusPage('373220');

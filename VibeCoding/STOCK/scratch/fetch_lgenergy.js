const https = require('https');
const cheerio = require('cheerio');

async function getFnGuideConsensus(code) {
  const url = `https://comp.fnguide.com/SVO2/ASP/SVD_Main.asp?pGB=1&gbb=10&cID=&MenuYn=Y&ReportGB=&NewMenuID=101&stkGb=701&gdBcd=&bms=&dtyn=0&ls_md=0000&lsq_md=0000&gicode=A${code}`;
  
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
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
  
  // 연간 하이라이트 테이블: #highlight_D_Y table.us_table_ty1
  const years = [];
  $('#highlight_D_Y table.us_table_ty1 thead tr').eq(1).find('th').each((i, el) => {
    let text = $(el).find('span.txt_acd').text();
    if (!text) {
      text = $(el).find('div').clone().children().remove().end().text();
    }
    let clean = text.trim().replace('/', '.');
    if (clean) years.push(clean);
  });

  console.log('Years:', years);

  const data = {};
  $('#highlight_D_Y table.us_table_ty1 tbody tr').each((i, el) => {
    const thText = $(el).find('th').text().trim().replace(/\s+/g, ' ');
    const tds = $(el).find('td');
    const rowVals = [];
    tds.each((j, td) => {
      let text = $(td).text().trim().replace(/,/g, '');
      rowVals.push(text === '' || text === 'N/A' || text === '완전잠식' || text === '적자전환' || text === '흑자전환' ? null : parseFloat(text));
    });
    if (thText) {
      data[thText] = rowVals;
    }
  });

  console.log('Parsed Highlights:', JSON.stringify(data, null, 2));
}

// 또한 네이버 금융 cop_analysis 테이블도 확인
async function getNaverConsensus(code) {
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
  const copTable = $('div.section.cop_analysis table');
  console.log('\n--- Naver Finance cop_analysis ---');
  const years = [];
  copTable.find('thead tr').eq(1).find('th').each((i, th) => {
    years.push($(th).text().trim().replace(/\s+/g, ''));
  });
  console.log('Naver Years:', years);

  copTable.find('tbody tr').each((i, tr) => {
    const title = $(tr).find('th').text().trim().replace(/\s+/g, '');
    const tds = $(tr).find('td');
    const vals = [];
    tds.each((j, td) => {
      vals.push($(td).text().trim().replace(/,/g, ''));
    });
    console.log(title, vals);
  });
}

async function run() {
  console.log('=== LG에너지솔루션 (373220) FnGuide & Naver 수집 ===');
  await getFnGuideConsensus('373220');
  await getNaverConsensus('373220');
}

run();

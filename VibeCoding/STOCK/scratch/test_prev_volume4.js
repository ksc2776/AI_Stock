const https = require('https');

async function fetchPrevVolume(code) {
  const url = 'https://finance.naver.com/item/sise_day.naver?code=' + code;
  const raw = await new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': 'https://finance.naver.com/' } }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });

  const body = raw.toString('latin1');
  
  // 실제 HTML에서 날짜+거래량 패턴으로 직접 파싱
  // 날짜: 2026.08.14 패턴 → 그 다음 7번째 숫자 셀이 거래량
  // 각 TR의 구조: 날짜 | 종가 | 전일비(부호+숫자) | 시가 | 고가 | 저가 | 거래량
  
  // 방법: 날짜 패턴 뒤로 나오는 td.num 안의 숫자들 추출
  const dataRows = [];
  
  // 전체 TR 단위로 분리
  const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch;
  while ((trMatch = trRegex.exec(body)) !== null) {
    const trHtml = trMatch[1];
    
    // 날짜 존재 확인
    const dateMatch = trHtml.match(/(\d{4}\.\d{2}\.\d{2})/);
    if (!dateMatch) continue;
    
    // TD 안의 숫자만 추출 (쉼표 포함한 숫자 패턴)
    // td class="num" 내부의 숫자 추출
    const tdNums = [];
    const tdRegex = /<td[^>]*class="num"[^>]*>([\s\S]*?)<\/td>/gi;
    let tdMatch;
    while ((tdMatch = tdRegex.exec(trHtml)) !== null) {
      const tdContent = tdMatch[1];
      // 숫자만 추출 (쉼표 제거)
      const nums = tdContent.match(/([\d]{1,3}(?:,[\d]{3})+|[\d]+)/g) || [];
      // 가장 큰 숫자 (종가, 거래량 등)
      const cleanNums = nums.map(n => parseInt(n.replace(/,/g, ''), 10)).filter(n => n > 0);
      if (cleanNums.length > 0) {
        tdNums.push(Math.max(...cleanNums));
      }
    }
    
    console.log('날짜:', dateMatch[1], '| td 숫자들:', tdNums);
    
    // 거래량 = 마지막 TD (7번째 td.num)
    if (tdNums.length >= 5) {
      const vol = tdNums[tdNums.length - 1];
      if (vol > 0) {
        dataRows.push({ date: dateMatch[1], volume: vol });
      }
    }
    if (dataRows.length >= 3) break;
  }
  
  console.log('\n최종:', JSON.stringify(dataRows, null, 2));
  return dataRows;
}

fetchPrevVolume('009150');

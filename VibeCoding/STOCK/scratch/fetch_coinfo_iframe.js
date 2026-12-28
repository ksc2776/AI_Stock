const https = require('https');
const cheerio = require('cheerio');

async function getCoinfoIframe(code) {
  const url = `https://finance.naver.com/item/coinfo.naver?code=${code}`;
  const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
  const html = await new Promise((resolve) => {
    https.get(url, { headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  });
  
  const $ = cheerio.load(html);
  const iframeSrc = $('iframe#coinfo_cp').attr('src');
  console.log('iframe#coinfo_cp src:', iframeSrc);

  if (iframeSrc) {
    const fnguideHtml = await new Promise((resolve) => {
      https.get(iframeSrc, { headers }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
    });

    const $fn = cheerio.load(fnguideHtml);
    console.log('\n--- FnGuide Iframe Parsed Tables ---');
    $fn('table').each((i, table) => {
      console.log(`\n[Table ${i}] id: ${$fn(table).attr('id')}, class: ${$fn(table).attr('class')}`);
      $fn(table).find('tr').slice(0, 10).each((j, tr) => {
        const rowText = $fn(tr).find('th, td').map((k, cell) => $fn(cell).text().trim().replace(/\s+/g, ' ')).get().join(' | ');
        if (rowText) console.log(`  Row ${j}: ${rowText}`);
      });
    });
  }
}

getCoinfoIframe('373220');

const https = require('https');
const cheerio = require('cheerio');

async function debugFnGuide(code) {
  const url = `https://comp.fnguide.com/SVO2/ASP/SVD_Consensus.asp?pGB=1&gbb=10&cID=&MenuYn=Y&ReportGB=&NewMenuID=108&stkGb=701&gicode=A${code}`;
  
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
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
  
  console.log('Tables found:');
  $('table').each((i, el) => {
    console.log(`Table ${i}: id="${$(el).attr('id')}", class="${$(el).attr('class')}", summary="${$(el).attr('summary')}"`);
    console.log('Sample content:', $(el).text().replace(/\s+/g, ' ').substring(0, 200));
  });
}

debugFnGuide('373220');

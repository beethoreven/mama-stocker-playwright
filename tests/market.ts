// 假的證交所、櫃買中心、公開資訊觀測站與 Yahoo 股市。股票、名稱與數字都是編的，欄位與寫法照各網站的樣子。

/** 後端會問的每一個地方。值是「網站＋路徑的開頭」。 */
export const PLACES = {
  收盤表_上市: 'openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL',
  收盤表_上櫃: 'www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes',
  殖利率_上市: 'openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL',
  殖利率_上櫃: 'www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis',
  即時行情: 'mis.twse.com.tw/stock/api/getStockInfo.jsp',
  Yahoo: 'tw.stock.yahoo.com/_td-stock/api/resource/StockServices.stockList',
  個股配息: 'mopsov.twse.com.tw/mops/web/ajax_t108sb27',
  上市ETF配息: 'www.twse.com.tw/rwd/zh/ETF/etfDiv',
  上櫃除息結果: 'www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ',
  上櫃除息預告: 'www.tpex.org.tw/openapi/v1/tpex_exright_prepost',
  上櫃ETF發放日: 'info.tpex.org.tw/api/etfExDivPopup',
  每月均價_上市: 'www.twse.com.tw/rwd/zh/afterTrading/FMSRFK',
  每月均價_上櫃: 'www.tpex.org.tw/www/zh-tw/statistics/monthlyStock',
} as const;
export type Place = keyof typeof PLACES;
/** 問「利率」「配息」「走勢」用不到的都算進來：官方網站與 Yahoo 全部。 */
export const EVERYWHERE = Object.keys(PLACES) as Place[];

/** 一次配息。日期寫 2026-12-09；沒有 pay 是發放日還沒公布，沒有 cash 是金額還沒公告。 */
export type Payout = { ex: string; pay?: string; cash?: number; /** 同一列裡特別股的現金 */ preferred?: number };

export type Stock = {
  code: string;
  name: string;
  market: 'tse' | 'otc';
  /** 收盤表上的收盤價。 */
  close: number | string;
  /** 即時行情：今天最後一筆成交價（沒有寫是今天還沒有成交）、昨收。 */
  last?: number;
  before?: number;
  /** Yahoo 的價格；沒有寫就是 Yahoo 沒有這支。 */
  yahoo?: number;
  /** 官方的殖利率；沒有寫就是不在表上。 */
  yield?: number | string;
  payouts?: Payout[];
  /** 每月均價；回 undefined 是那個月沒有資料。 */
  monthly?: (year: number, month: number, market: 'tse' | 'otc') => number | undefined;
};

/** 各網站的民國日期寫法：1151209、115/12/09、115年12月09日。 */
function roc(day: string | undefined, style: 'digits' | 'slash' | 'words'): string {
  if (!day) return '';
  const [year, month, date] = day.split('-');
  const y = String(Number(year) - 1911);
  return style === 'digits' ? y + month + date : style === 'slash' ? `${y}/${month}/${date}` : `${y}年${month}月${date}日`;
}
const four = (n: number | undefined) => (n === undefined ? '-' : n.toFixed(4));
const isEtf = (stock: Stock) => stock.code.startsWith('00');

export class Market {
  stocks: Stock[] = [];
  /** 即時行情與 Yahoo 的資料是哪個交易日的。 */
  day = '2026-11-12';
  /** 收盤表與殖利率表是哪個交易日的。 */
  tableDay = '2026-11-11';

  /** 上市櫃一支股票。放進來的是複本，案例之後怎麼改都不影響別的案例。 */
  list(...stocks: Stock[]): void { this.stocks.push(...stocks.map((stock) => ({ ...stock }))); }
  stock(code: string): Stock { return this.stocks.find((stock) => stock.code === code)!; }

  /** 照網站的樣子回答。字串是網頁，其他是 JSON。 */
  answer(place: Place, url: URL, form: URLSearchParams): unknown {
    const on = (market: 'tse' | 'otc') => this.stocks.filter((stock) => stock.market === market);
    const find = (code: string | null) => this.stocks.find((stock) => stock.code === code);
    switch (place) {
      case '收盤表_上市': return on('tse').map(({ code, name, close }) => ({ Date: roc(this.tableDay, 'digits'), Code: code, Name: name, TradeVolume: '1234567', OpeningPrice: String(close), ClosingPrice: String(close), Change: '0.5000', Transaction: '890' }));
      case '收盤表_上櫃': return on('otc').map(({ code, name, close }) => ({ Date: roc(this.tableDay, 'digits'), SecuritiesCompanyCode: code, CompanyName: name, Close: String(close), Change: '+0.10 ', Open: String(close) }));
      case '殖利率_上市': return on('tse').filter((s) => s.yield !== undefined).map(({ code, name, yield: y }) => ({ Date: roc(this.tableDay, 'digits'), Code: code, Name: name, PEratio: '12.30', DividendYield: String(y), PBratio: '1.50' }));
      case '殖利率_上櫃': return on('otc').filter((s) => s.yield !== undefined).map(({ code, name, yield: y }) => ({ Date: roc(this.tableDay, 'digits'), SecuritiesCompanyCode: code, CompanyName: name, PriceEarningRatio: '12.30', YieldRatio: String(y), PriceBookRatio: '1.50' }));
      case '即時行情': {
        const [market, code] = /^(tse|otc)_(\w+)\.tw$/.exec(url.searchParams.get('ex_ch') ?? '')?.slice(1) ?? [];
        const stock = on(market as 'tse' | 'otc').find((each) => each.code === code);
        const rows = stock ? [{
          c: code, n: stock.name, ex: market, d: this.day.replaceAll('-', ''), t: '10:00:00', y: four(stock.before),
          // 盤中絕大多數的時候 z 是 -，最後一筆成交在 trade 裡。
          z: '-', ...(stock.last === undefined ? {} : { trade: { t: '09:59:55', z: four(stock.last) } }),
        }] : [];
        return { msgArray: rows, rtcode: '0000', rtmessage: 'OK' };
      }
      case 'Yahoo': {
        const symbol = url.pathname.split(';symbols=')[1];
        const stock = this.stocks.find((each) => `${each.code}.${each.market === 'tse' ? 'TW' : 'TWO'}` === symbol);
        return stock?.yahoo === undefined ? [] : [{ symbol, symbolName: stock.name, price: { raw: String(stock.yahoo), fmt: String(stock.yahoo) }, regularMarketPreviousClose: { raw: String(stock.before ?? stock.yahoo) }, regularMarketTime: `${this.day}T02:00:00Z` }];
      }
      case '個股配息': {
        const market = form.get('TYPEK') === 'sii' ? 'tse' : 'otc';
        const rows = on(market).filter((stock) => !isEtf(stock)).flatMap((stock) => (stock.payouts ?? [])
          .filter(({ ex }) => Number(ex.slice(0, 4)) - 1911 === Number(form.get('year')))
          .map(({ ex, pay, cash, preferred }) => [stock.code, stock.name, '114年年度', '', '0.0', '0.0', '', (cash ?? 0).toFixed(8), '0.0', (preferred ?? 0).toFixed(8), roc(ex, 'slash'), roc(pay, 'slash'), '', '', '', '115/02/20', '17:05:30', '新台幣 10.0000元']));
        if (!rows.length) return '<html><body><center><h3><font color="#cc0033">查詢無資料！</font></h3></center></body></html>';
        return `<html><body><table class='hasBorder'><tr class='tblHead'><th>公司代號</th><th>公司名稱</th></tr>\n${rows.map((cells) => `<tr class='even'>${cells.map((cell) => `<td style='text-align:center !important;'>&nbsp;${cell}</td>`).join('')}</tr>`).join('\n')}</table></body></html>`;
      }
      case '上市ETF配息': {
        const stock = find(url.searchParams.get('stkNo'));
        return { stat: 'OK', data: (stock?.payouts ?? []).map(({ ex, pay, cash }) => [stock!.code, stock!.name, roc(ex, 'words'), roc(ex, 'words'), roc(pay, 'words'), cash === undefined ? '' : String(cash), '115']) };
      }
      case '上櫃除息結果': return { stat: 'ok', tables: [{ title: '除權除息計算結果表', data: on('otc').flatMap((stock) => (stock.payouts ?? []).filter(({ ex }) => ex <= this.day).map(({ ex, cash }) => [roc(ex, 'slash'), stock.code, stock.name, '30.00', '29.90', '0.000000', (cash ?? 0).toFixed(6), (cash ?? 0).toFixed(6), '息'])) }] };
      case '上櫃除息預告': return on('otc').flatMap((stock) => (stock.payouts ?? []).filter(({ ex }) => ex > this.day).map(({ ex, cash }) => ({ ExRrightsExDividendDate: roc(ex, 'digits'), SecuritiesCompanyCode: stock.code, CompanyName: stock.name, ExRrightsExDividend: '除息', CashDividend: cash === undefined ? '' : cash.toFixed(8) })));
      // 除息之後才查得到發放日，而且只有最近兩次。
      case '上櫃ETF發放日': return (find(form.get('stkNo'))?.payouts ?? []).filter(({ ex, pay }) => ex <= this.day && pay).slice(-2).map(({ ex, pay }) => ({ divDate: roc(ex, 'slash'), inDate: roc(pay, 'slash') }));
      case '每月均價_上市': {
        const year = Number(url.searchParams.get('date')!.slice(0, 4));
        const rows = this.#months(find(url.searchParams.get('stockNo')), 'tse', year).map(([month, price]) => [year - 1911, month, '999.00', '1.00', price.toLocaleString('en-US', { minimumFractionDigits: 2 }), '1,234', '5,678', '9,012', '0.1']);
        return rows.length ? { stat: 'OK', data: rows } : { stat: '很抱歉，沒有符合條件的資料!' };
      }
      case '每月均價_上櫃': {
        const year = Number(form.get('date')!.slice(0, 4));
        return { stat: 'ok', tables: [{ data: this.#months(find(form.get('code')), 'otc', year).map(([month, price]) => [String(year - 1911), String(month), '999.00', '1.00', price.toFixed(2), '1', '2', '3', '0.1']) }] };
      }
    }
  }

  /** 那一年到這個月為止，有資料的月份。 */
  #months(stock: Stock | undefined, market: 'tse' | 'otc', year: number): [number, number][] {
    const price = stock?.monthly ?? ((_y, m, on) => (on === stock?.market ? 20 + m : undefined));
    return Array.from({ length: 12 }, (_, i) => i + 1)
      .filter((month) => stock && `${year}-${String(month).padStart(2, '0')}` <= this.day.slice(0, 7))
      .flatMap((month) => { const p = price(year, month, market); return p === undefined ? [] : [[month, p] as [number, number]]; });
  }
}

// ---------------------------------------------------------------- 編出來的股票

/** 上市的個股，一年配四次，下一次（2026/12/9 除息）已經公告。 */
export const WHALE: Stock = {
  code: '9971', name: '藍鯨電', market: 'tse', close: 100, before: 100, last: 102.5, yahoo: 103, yield: 3.21,
  payouts: [
    { ex: '2025-12-10', pay: '2026-01-08', cash: 1 }, { ex: '2026-03-11', pay: '2026-04-09', cash: 1 },
    { ex: '2026-06-10', pay: '2026-07-09', cash: 1.1 }, { ex: '2026-09-09', pay: '2026-10-08', cash: 1.2 },
    { ex: '2026-12-09', pay: '2027-01-07', cash: 1.25 },
  ],
};
/** 上櫃的個股，一年配一次，下一次還沒公告。 */
export const DEER: Stock = {
  code: '9982', name: '小鹿科', market: 'otc', close: 57.05, before: 57.05, last: 58, yahoo: 58.5, yield: 4.8,
  payouts: [{ ex: '2025-07-16', pay: '2025-08-14', cash: 2.5 }, { ex: '2026-07-15', pay: '2026-08-13', cash: 2.8 }],
};
/** 上市的 ETF，一年配四次。過去 365 天配了 0.3＋0.3＋0.35＋0.35＝1.3；下一次只公告了日期。 */
export const HIGH: Stock = {
  code: '00999', name: '測試高息', market: 'tse', close: 19.8, before: 19.8, last: 20, yahoo: 25,
  payouts: [
    { ex: '2025-10-21', pay: '2025-11-18', cash: 0.9 }, { ex: '2026-01-20', pay: '2026-02-24', cash: 0.3 },
    { ex: '2026-04-21', pay: '2026-05-19', cash: 0.3 }, { ex: '2026-07-21', pay: '2026-08-18', cash: 0.35 },
    { ex: '2026-10-20', pay: '2026-11-10', cash: 0.35 }, { ex: '2027-01-19', pay: '2027-02-23' },
  ],
};
/** 上櫃的 ETF，每個月配。上一次除息後 21 天發放；下一次（2026/11/19 除息）的發放日還沒公布。 */
export const BOND: Stock = {
  code: '00999B', name: '測試美債', market: 'otc', close: 30, before: 30, last: 30.2, yahoo: 30.4,
  payouts: [
    { ex: '2026-08-18', pay: '2026-09-08', cash: 0.1 }, { ex: '2026-09-17', pay: '2026-10-08', cash: 0.1 },
    { ex: '2026-10-15', pay: '2026-11-05', cash: 0.1 }, { ex: '2026-11-19', cash: 0.12 },
  ],
};
/** 名稱裡沒有中文字。 */
export const LATIN: Stock = { code: '9973', name: 'QTK-KY', market: 'tse', close: 41, before: 41, last: 42, yahoo: 42 };
export const DIGIT: Stock = { code: '9974', name: 'M77', market: 'otc', close: 76, before: 76, last: 77, yahoo: 77 };

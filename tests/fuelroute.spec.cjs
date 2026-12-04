const { test, expect } = require('@playwright/test');
const oldReport = {
  from:'2026-11-17',to:'2026-11-23',source:'https://doe.gov.ph/report.pdf',
  areas:{ 'Makati City':{ DIESEL:[85,89,86.1] } }
};
const routePoints = [[14.48748,121.04306],[14.515,121.031],[14.54909,121.02788]];
const routeFixture = {
  summary: { lengthInMeters: 8100, travelTimeInSeconds: 1800 },
  legs: [{ points: routePoints.map(([latitude,longitude]) => ({ latitude, longitude })) }]
};
const mapTile = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPrsAAAAASUVORK5CYII=', 'base64');

async function openPlanner(page, options = {}) {
  // Leaflet uses Date.now() to distinguish a double tap from two separate taps.
  if (!options.interactiveMap) await page.clock.setFixedTime(new Date(options.now ?? '2026-11-29T04:00:00Z'));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'http://127.0.0.1:8767') return route.continue();
    if (options.interactiveMap && url.pathname.endsWith('/dist/leaflet.js')) {
      return route.fulfill({path:require.resolve('leaflet/dist/leaflet.js')});
    }
    if (options.interactiveMap && url.pathname.endsWith('/dist/leaflet.css')) {
      return route.fulfill({path:require.resolve('leaflet/dist/leaflet.css')});
    }
    if (options.interactiveMap && url.hostname === 'tile.openstreetmap.org') {
      return route.fulfill({contentType:'image/png',body:mapTile});
    }
    if (url.pathname.endsWith('/fuel-prices.json')) {
      const report = options.getReport ? options.getReport() : oldReport;
      return report ? route.fulfill({ json: report }) : route.fulfill({ status: 503 });
    }
    if (url.pathname === '/capabilities') return route.fulfill({ json: options.capabilities ?? {} });
    if (url.pathname === '/price-feedback' && options.priceResponse) return options.priceResponse(route);
    if (url.pathname === '/report' && options.reportResponse) return options.reportResponse(route);
    if (url.pathname === '/resolve') return route.fulfill({ json: {
      url: 'https://www.google.com/maps/dir/?api=1&origin=14.48748%2C121.04306&destination=14.54909%2C121.02788&travelmode=driving'
    } });
    if (url.pathname === '/route') {
      if (options.routeResponse) return options.routeResponse(route);
      return route.fulfill({ json: { routes: [routeFixture] } });
    }
    if (url.hostname === 'routing.openstreetmap.de') {
      if (options.noRoute) return route.fulfill({status:400,json:{code:'NoSegment'}});
      if (options.baselineFailure) return route.fulfill({ status: 503 });
      return route.fulfill({ json: { routes: [{
        geometry:{ coordinates:routePoints.map(([lat,lon])=>[lon,lat]) }, distance:8100, duration:1200, legs:[]
      }] } });
    }
    if (url.pathname === '/v1/elevation') return route.fulfill({ status:503 });
    return route.abort();
  });
  await page.goto('/fuelroute-ph.html');
  await expect(page.locator('#refresh-prices')).toBeEnabled();
}

async function lookup(page) {
  await page.getByRole('button', { name:'Look up gas prices' }).click();
  await page.locator('#fuel-area').selectOption('Makati City');
}

async function importTrip(page) {
  await page.getByRole('button',{ name:'Maps link',exact:true }).click();
  await page.locator('#maps-link').fill('https://maps.app.goo.gl/fixture123');
  await page.getByRole('button',{ name:'Use Maps link',exact:true }).click();
  await expect(page.locator('#origin')).toHaveValue('14.48748,121.04306');
  await expect(page.locator('#destination')).toHaveValue('14.54909,121.02788');
}

async function tapMap(page, x, y, hasTouch) {
  const {x:left,y:top} = await page.locator('#map').boundingBox();
  const point = await page.evaluate(([x,y]) => {
    const {lat,lng} = map.containerPointToLatLng([x,y]);
    return [lat,lng];
  },[x,y]);
  if (hasTouch) await page.touchscreen.tap(left + x,top + y);
  else await page.mouse.click(left + x,top + y);
  return point;
}

test('places and edits exact map pins, with map controls beside the planner', async ({page,hasTouch}) => {
  let sent;
  await openPlanner(page,{interactiveMap:true,routeResponse:route => {
    sent = route.request().postDataJSON().points;
    return route.fulfill({json:{routes:[routeFixture]}});
  }});
  const picker = page.getByRole('group',{name:'Pick trip points'});
  const tools = page.getByRole('group',{name:'Map controls'});
  const panel = page.getByRole('complementary',{name:'Plan your drive'});
  const mobile = page.viewportSize().width <= 760;
  const verifyControls = async () => {
    await expect.poll(async () => {
      const [card,controls] = await Promise.all([panel.boundingBox(),tools.boundingBox()]);
      if (!card || !controls) return false;
      if (mobile) return Math.abs(card.y - (controls.y + controls.height) - 8) < 2 &&
        Math.abs(card.x + card.width - (controls.x + controls.width)) < 2;
      return Math.abs(controls.x - (card.x + card.width) - 8) < 2 && Math.abs(controls.y - card.y) < 2;
    }).toBe(true);
  };
  await verifyControls();
  await page.getByRole('button',{name:'Pick on map'}).click();
  await expect(picker.getByRole('status')).toHaveText('Tap the map to place A.');
  await verifyControls();
  const {width} = await page.locator('#map').boundingBox();
  await tapMap(page,Math.round(width * .55),125,hasTouch);
  await expect(picker.getByRole('status')).toHaveText('A placed. Tap the map to place B.');
  const b = await tapMap(page,Math.round(width * .68),175,hasTouch);
  await expect(picker.getByRole('status')).toContainText('Pins ready.');
  await picker.getByRole('button',{name:'A · Start'}).click();
  const a = await tapMap(page,Math.round(width * .59),100,hasTouch);
  await expect(picker.getByRole('status')).toContainText('Pins ready.');
  await picker.getByRole('button',{name:'Use pins'}).click();
  await expect(page.getByRole('combobox',{name:'Origin',exact:true})).toHaveValue('Pinned start');
  await expect(page.getByRole('combobox',{name:'Destination',exact:true})).toHaveValue('Pinned destination');
  await page.locator('#price').fill('85');
  await page.getByRole('button',{name:'Calculate routes'}).click();
  await expect(page.getByRole('heading',{name:'Trip estimate'})).toBeVisible();
  for (const [i,point] of [a,b].entries()) {
    expect(sent[i][0]).toBeCloseTo(point[0],10);
    expect(sent[i][1]).toBeCloseTo(point[1],10);
  }
  if (!mobile) await page.getByRole('button',{name:'Hide planner'}).click();
  await verifyControls();
});

test('supports typed and pinned points, cancellation, and a no-road message', async ({page,hasTouch}) => {
  await openPlanner(page,{interactiveMap:true,noRoute:true,routeResponse:route => route.fulfill({status:503,json:{}})});
  const origin = page.getByRole('combobox',{name:'Origin',exact:true});
  const destination = page.getByRole('combobox',{name:'Destination',exact:true});
  const start = page.getByRole('button',{name:'Pick on map'});
  const picker = page.getByRole('group',{name:'Pick trip points'});
  const apply = picker.getByRole('button',{name:'Use pins'});
  await origin.fill('SM City Bicutan');
  await start.click();
  await expect(picker.getByRole('button',{name:'B · Destination'})).toHaveAttribute('aria-pressed','true');
  const {x,y,width} = await page.locator('#map').boundingBox();
  await page.mouse.dblclick(x + width * .6,y + 95);
  // A zoom must outlast the single-tap delay without selecting a point.
  await page.waitForTimeout(400);
  await expect(apply).toBeDisabled();
  await page.mouse.move(x + width * .6,y + 110);
  await page.mouse.down();
  await page.mouse.move(x + width * .65,y + 155,{steps:5});
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(apply).toBeDisabled();
  await tapMap(page,Math.round(width * .68),105,hasTouch);
  await expect(apply).toBeEnabled();
  await picker.getByRole('button',{name:'Cancel'}).click();
  await expect(origin).toHaveValue('SM City Bicutan');
  await expect(destination).toHaveValue('');

  await start.click();
  await page.locator('#map').focus();
  await page.keyboard.press('Enter');
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(origin).toHaveValue('SM City Bicutan');
  await expect(destination).toHaveValue('Pinned destination');
  await page.locator('#price').fill('85');
  await page.getByRole('button',{name:'Calculate routes'}).click();
  await expect(page.locator('#status')).toContainText('Try moving A or B closer to a road.');
});

test('expired prices require a choice, and refresh preserves manual entry', async ({ page }) => {
  await openPlanner(page);
  await lookup(page);
  await expect(page.locator('#price-source')).toContainText('Older DOE report');
  await expect(page.locator('#price')).toHaveValue('');
  await page.getByRole('button',{ name:'Use older price' }).click();
  await expect(page.locator('#price')).toHaveValue(String(oldReport.areas['Makati City'].DIESEL[2]));
  await expect(page.locator('#pump-price-note')).toContainText('Using an older DOE price');
  await page.locator('#price').fill('85');
  await page.getByRole('button',{ name:'Refresh prices' }).click();
  await expect(page.locator('#price-update')).toHaveText('No newer prices.');
  await expect(page.locator('#price')).toHaveValue('85');
  await expect(page.locator('#pump-price-note')).toBeHidden();
});

test('current DOE prices fill automatically and a malformed refresh preserves them', async ({ page }) => {
  let current = oldReport;
  await openPlanner(page,{ now:'2026-11-23T15:59:59Z',getReport:()=>current });
  await lookup(page);
  const price = String(oldReport.areas['Makati City'].DIESEL[2]);
  await expect(page.locator('#price')).toHaveValue(price);
  current = { ...oldReport, to:'2026-11-30',areas:{ 'Makati City':{ DIESEL:[80,90,120] } } };
  await page.getByRole('button',{ name:'Refresh prices' }).click();
  await expect(page.locator('#price-update')).toContainText('last report');
  await expect(page.locator('#price')).toHaveValue(price);
});

test('a short link can produce a route, with the price source, terrain caveat, and zero toll', async ({ page }) => {
  await openPlanner(page);
  await importTrip(page);
  await page.locator('#price').fill('85');
  await page.getByRole('button',{ name:'Calculate routes',exact:true }).click();
  await expect(page.locator('#result-source')).toHaveText('Live traffic');
  await expect(page.locator('#drive-time')).toHaveText('30 min');
  await expect(page.locator('#estimate-price')).toHaveText('₱85.00/L · Your price');
  await expect(page.locator('#estimate-caveats')).toContainText('Flat terrain assumed');
  await expect(page.locator('#toll-total')).toHaveText('Tolls excluded');
  const fuelCost = (await page.locator('#fuel-cost').textContent()).trim();
  await page.getByRole('button',{ name:'Add tolls' }).click();
  await page.locator('#toll').fill('0');
  await expect(page.locator('#toll-total')).toHaveText('Toll entered: ₱0.00 · Fuel + tolls ' + fuelCost);
});

test('scheduled route falls back to OSRM without claiming a traffic forecast', async ({ page }) => {
  await openPlanner(page,{ routeResponse:async route => {
    expect(route.request().postDataJSON().departure).toBe('2026-11-30T01:00:00.000Z');
    return route.fulfill({ status:429,json:{} });
  } });
  await importTrip(page);
  await page.locator('#price').fill('85');
  await page.locator('#departure-mode').selectOption('later');
  await page.locator('#departure').fill('2026-11-30T09:00');
  await page.getByRole('button',{ name:'Calculate routes',exact:true }).click();
  await expect(page.locator('#result-source')).toHaveText('Traffic unavailable');
  await expect(page.locator('#drive-time')).toHaveText('20 min');
  await expect(page.locator('#estimate-caveats')).toContainText('Time of day doesn’t change this estimate');
});

test('a provider outage preserves the trip and calculation can be retried', async ({ page }) => {
  let unavailable = true;
  await openPlanner(page,{ baselineFailure:true,routeResponse:route => unavailable
    ? route.fulfill({ status:503,json:{} })
    : route.fulfill({ json:{ routes:[routeFixture] } }) });
  await importTrip(page);
  await page.locator('#price').fill('85');
  const calculate = page.getByRole('button',{ name:'Calculate routes',exact:true });
  await calculate.click();
  await expect(page.locator('#status')).toContainText('Routing is temporarily unavailable');
  await expect(page.locator('#origin')).toHaveValue('14.48748,121.04306');
  await expect(page.locator('#price')).toHaveValue('85');
  unavailable = false;
  await calculate.click();
  await expect(page.locator('#drive-time')).toHaveText('30 min');
});

test('the header and footer fit, and theme preference survives reload', async ({ page }) => {
  await openPlanner(page);
  const layout = await page.evaluate(() => ({
    viewport:document.documentElement.clientWidth,
    content:document.documentElement.scrollWidth,
    footerGap:document.querySelector('footer').getBoundingClientRect().top -
      document.querySelector('#planner').getBoundingClientRect().bottom
  }));
  expect(layout.content).toBeLessThanOrEqual(layout.viewport);
  expect(layout.footerGap).toBeLessThan(48);
  const theme = page.locator('#theme-toggle');
  const report = page.locator('#report');
  if (layout.viewport <= 760) {
    const size = await report.boundingBox();
    expect(size.width).toBeLessThanOrEqual(48);
    expect(size.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.locator('.brand')).toHaveText('FuelRoute PH');
  await expect(page.locator('.brand svg, .brand img')).toHaveCount(0);
  await theme.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await theme.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
});

test('reports can be retried without including trip details', async ({ page }) => {
  const reports = [];
  await openPlanner(page,{ reportResponse:route => {
    reports.push(route.request().postDataJSON());
    return route.fulfill({ status:reports.length === 1 ? 503 : 200,json:{} });
  } });
  await page.getByRole('button',{ name:'Report a problem' }).click();
  const dialog = page.getByRole('dialog',{ name:'Report a problem' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('What went wrong?').selectOption('display');
  const send = dialog.getByRole('button',{ name:'Send report' });
  await send.click();
  await expect(dialog.getByRole('status')).toContainText('Could not send');
  await send.click();
  await expect(dialog.getByRole('status')).toContainText('Your report was sent');
  expect(reports).toHaveLength(2);
  expect(reports[0]).toEqual({ id:expect.any(String),category:'display',version:expect.any(String),source:'none' });
  expect(reports[1]).toEqual(reports[0]);
  await dialog.getByRole('button',{ name:'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('a successful calculation offers a delayed standalone fuel-cost vote', async ({ page }) => {
  const votes = [];
  await openPlanner(page,{ capabilities:{priceFeedback:true},priceResponse:route => {
    votes.push(route.request().postDataJSON());
    return route.fulfill({ json:{ok:true} });
  } });
  const rating = page.getByRole('dialog',{name:'Was the cost right?'});
  const result = page.getByRole('heading',{name:'Trip estimate'});
  await expect(page.locator('#results #price-rating')).toHaveCount(0);
  await expect(rating).toBeHidden();
  await importTrip(page);
  await page.locator('#price').fill('85.25');
  const calculate = page.getByRole('button',{name:'Calculate routes',exact:true});
  await calculate.click();
  await expect(result).toBeVisible();
  await expect(rating).toBeHidden();
  await expect(rating).toBeVisible();
  await expect(result).toBeFocused();
  await rating.getByRole('button',{name:'Skip rating',exact:true}).click();
  await expect(rating).toBeHidden();
  expect(votes).toHaveLength(0);
  if (await page.getByRole('button',{name:'Show planner',exact:true}).isVisible()) {
    await page.getByRole('button',{name:'Show planner',exact:true}).click();
  }
  await calculate.click();
  const cost = await page.locator('#fuel-cost').textContent();
  await rating.getByRole('button',{name:'Yes, fuel cost looks right',exact:true}).click();
  await expect(rating).toContainText('Your vote was saved.');
  expect(votes).toEqual([{
    id:expect.any(String),version:'map-planner-2',vote:'up',direction:null,
    vehicle:'innova-2016-diesel',vehicleType:'mpv',fuel:'diesel',unitPriceCentavos:8525,
    costCentavos:Math.round(Number(cost.replace(/[^0-9.]/g,'')) * 100),
    priceKind:'manual',distance:'under10',routing:'traffic'
  }]);
});

test('a negative vote waits for a comparison and can retry with the same data', async ({ page }) => {
  const votes = [];
  await openPlanner(page,{ capabilities:{priceFeedback:true},priceResponse:route => {
    votes.push(route.request().postDataJSON());
    return route.fulfill({ status:votes.length === 1 ? 503 : 200,json:{ok:votes.length > 1} });
  } });
  await importTrip(page);
  await page.locator('#vehicle').click();
  await page.getByText('Add my car',{exact:true}).click();
  await page.locator('#custom-car-name').fill('My private car name');
  await page.locator('#custom-body-style').selectOption('pickup');
  await page.locator('#custom-economy').fill('12');
  await page.getByRole('button',{name:'Use this car'}).click();
  await page.locator('#price').fill('71.50');
  await page.getByRole('button',{name:'Calculate routes',exact:true}).click();
  const rating = page.getByRole('dialog',{name:'Was the cost right?'});
  const down = rating.getByRole('button',{name:'No, fuel cost looks off',exact:true});
  await down.click();
  await expect(down).toBeHidden();
  await rating.getByRole('button',{name:'Back to rating'}).click();
  await expect(down).toBeFocused();
  await down.click();
  await expect(rating.getByRole('button',{name:'Estimate was too high'})).toBeVisible();
  expect(votes).toHaveLength(0);
  await rating.getByRole('button',{name:'Estimate was too low'}).click();
  await expect(rating).toContainText('Couldn’t save your vote.');
  await rating.getByRole('button',{name:'Retry vote'}).click();
  await expect(rating).toContainText('Your vote was saved.');
  expect(votes).toHaveLength(2);
  expect(votes[0]).toMatchObject({vote:'down',direction:'estimate_low',vehicle:'custom',vehicleType:'pickup',fuel:'gasoline',unitPriceCentavos:7150});
  expect(JSON.stringify(votes[0])).not.toContain('My private car name');
  expect(votes[1]).toEqual(votes[0]);
});

test('changing trip inputs cancels a pending feedback prompt', async ({ page }) => {
  await page.clock.install();
  await openPlanner(page,{capabilities:{priceFeedback:true}});
  await importTrip(page);
  await page.locator('#price').fill('85');
  await page.getByRole('button',{name:'Calculate routes',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Trip estimate'})).toBeVisible();
  const rating = page.getByRole('dialog',{name:'Was the cost right?'});
  await expect(rating).toBeHidden();
  const showPlanner = page.getByRole('button',{name:'Show planner',exact:true});
  if (await showPlanner.isVisible()) await showPlanner.click();
  await page.locator('#price').fill('86');
  await expect(page.locator('#result-source')).toHaveText('Previous estimate');
  await page.clock.fastForward(3500);
  await expect(rating).toBeHidden();
});

test('help and the compact planner disclosures are available without extra copy', async ({ page }) => {
  await openPlanner(page);
  const linkMode = page.getByRole('button',{name:'Maps link',exact:true});
  await linkMode.click();
  const link = page.getByRole('textbox',{name:'Google Maps link'});
  const send = page.getByRole('button',{name:'Use Maps link'});
  const help = page.getByRole('button',{name:'Help with Google Maps links'});
  const tooltip = page.getByRole('tooltip');
  await expect(link).toBeVisible();
  await expect(send).toBeVisible();
  await expect(linkMode).toHaveText('Maps link');
  await expect(send).toHaveText('');
  await expect(page.locator('label[for="price"]')).toHaveText('Gas price');
  await expect(page.getByRole('button',{name:'Calculate routes',exact:true})).toHaveText('Calculate routes');
  const [fieldBox,sendBox] = await Promise.all([link.boundingBox(),send.boundingBox()]);
  expect(sendBox.width).toBeGreaterThanOrEqual(44);
  expect(sendBox.x).toBeGreaterThanOrEqual(fieldBox.x + fieldBox.width);
  expect(Math.abs(sendBox.y - fieldBox.y)).toBeLessThan(4);
  await expect(tooltip).toBeHidden();
  if (await page.evaluate(() => matchMedia('(hover: hover)').matches)) {
    await help.hover();
    await expect(tooltip).toContainText('tap Share');
    await link.hover();
    await expect(tooltip).toBeHidden();
  }
  await page.getByRole('button',{name:'Enter places',exact:true}).focus();
  await page.keyboard.press('Tab');
  await expect(help).toBeFocused();
  await expect(tooltip).toContainText('tap Share');
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await help.click();
  await expect(tooltip).toContainText('tap Share');
  await link.fill('https://maps.app.goo.gl/fixture123');
  await link.press('Enter');
  await expect(page.locator('#destination')).toHaveValue('14.54909,121.02788');
  await expect(tooltip).toBeHidden();
  await expect(page.getByRole('button',{name:'Try an example'})).toHaveCount(0);
  const options = page.getByRole('button',{name:'Trip options',exact:true});
  await expect(options).toHaveAttribute('aria-expanded','false');
  await expect(options).toHaveText('Trip options');
  await options.click();
  await expect(page.getByLabel('People including driver')).toBeVisible();
  await expect(page.getByLabel('A/C',{exact:true})).toBeChecked();
  await expect(page.getByLabel('Avoid tolls')).not.toBeChecked();
  await page.locator('.symbol-toggle').filter({has:page.locator('#ac')}).click();
  await expect(page.getByLabel('A/C',{exact:true})).not.toBeChecked();
  await page.locator('.symbol-toggle').filter({has:page.locator('#avoid')}).click();
  await expect(page.getByLabel('Avoid tolls')).toBeChecked();
  await page.getByRole('button',{name:'Optional total weight'}).click();
  await expect(page.getByLabel('People and bags in kilograms')).toBeVisible();
  const order = await page.locator('#vehicle, #toggle-trip-settings, #departure-mode').evaluateAll(nodes => nodes.map(node => node.id));
  expect(order).toEqual(['vehicle','toggle-trip-settings','departure-mode']);
});

test('a compact route comparison can select another route and still show the breakdown', async ({ page }) => {
  const second = { ...routeFixture, summary:{ lengthInMeters:9500,travelTimeInSeconds:2400 } };
  await openPlanner(page,{ routeResponse:route => route.fulfill({ json:{routes:[routeFixture,second]} }) });
  await importTrip(page);
  await page.locator('#price').fill('85');
  await page.getByRole('button',{name:'Calculate routes',exact:true}).click();
  const compare = page.getByRole('button',{name:'Compare routes'});
  await expect(compare).toHaveAttribute('aria-expanded','false');
  await compare.click();
  await expect(compare).toHaveText('Compare routes');
  await expect(page.locator('#metrics dt')).toHaveText(['Fuel cost','Fuel needed','Drive time','Distance']);
  await expect(page.locator('.route-columns')).toHaveText('RouteTimeFuelCost');
  await expect(page.locator('#pick-0')).toHaveAccessibleName(/Fastest/);
  await expect(page.locator('#pick-0')).not.toContainText('Fastest');
  await expect(page.locator('#pick-0')).toHaveAttribute('aria-pressed','true');
  await page.locator('#pick-1').click();
  await expect(page.locator('#pick-1')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#drive-time')).toHaveText('40 min');
  await expect(page.locator('#distance')).toHaveText('9.5');
  await page.getByRole('button',{name:'Estimate details',exact:true}).click();
  await expect(page.locator('#breakdown')).toContainText('Air resistance');
});

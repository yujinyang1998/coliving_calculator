// Playwright MCP layout, keyboard and visibility journey. Private expectations
// come from the verified local source at runtime; only pass labels are returned.
// Browser storage is isolated and discarded when this context closes.
async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await context.newPage(), checks = [], errors = [], screenshots = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (condition, label) => { if (!condition) throw Error(label); checks.push(label); };
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  const go = async url => {
    await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url);
    await p.locator('.history-workspace:visible').waitFor();
  };
  const login = async account => {
    await p.locator('#login-email input').fill(account.email);
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.history-workspace:visible').waitFor();
  };
  try {
    const response = await context.request.get('http://127.0.0.1:5173/__local/household-history', { headers: { 'X-Local-Verification': '1' } });
    check(response.ok(), 'Verified private source is available for layout expectations');
    const source = await response.json(), first = source.periods[0];
    const owner = source.profile.accounts.find(account => account.id === source.profile.primaryOwnerId);
    const resident = source.profile.accounts.find(account => account.id !== owner.id && first.roster.some(person => person.id === account.id));
    const residentIds = source.profile.residents.filter(person => person.accountId === resident.id).map(person => person.id);
    await p.goto('http://127.0.0.1:5173/?dataset=workbook');
    await login(owner);
    const picker = p.locator('#billing-period-picker:visible');
    check(await picker.locator('option[value^="history-"]').count() === source.periods.length, 'Period choices match verified history');
    await picker.focus();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    check(await picker.inputValue() === source.periods[1].id, 'Native period selector works with keyboard');
    await p.locator('#previous-billing-period:visible').focus();
    await p.keyboard.press('Enter');
    check(await picker.inputValue() === first.id, 'Previous period button works with keyboard');
    check(await p.locator('#previous-billing-period:visible').getAttribute('aria-disabled') === 'true', 'Earliest previous-period control is disabled');

    const annotated = source.periods.find(period => /paid/i.test(period.label));
    check(Boolean(annotated), 'Source contains an annotated worksheet to verify');
    await picker.selectOption(annotated.id);
    const disclosure = p.locator('#history-source-details:visible'), summary = disclosure.locator('summary');
    await summary.focus();
    await p.keyboard.press('Enter');
    check(await disclosure.getAttribute('open') !== null, 'Source disclosure opens by keyboard');
    check(await p.locator('#history-original-label:visible').innerText() === annotated.label, 'Original annotated worksheet label is preserved exactly');
    check((await disclosure.innerText()).includes('does not create a provider payment'), 'Source annotation explicitly creates no payment');
    check(await summary.evaluate(node => getComputedStyle(node).outlineStyle !== 'none'), 'Disclosure has visible keyboard focus');
    await p.setViewportSize({ width: 320, height: 844 });
    check(await fits(), 'Expanded original and corrected inputs fit 320px');
    await summary.click();
    await picker.selectOption(first.id);

    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      check(await fits(), `Imported household has no horizontal overflow at ${width}px`);
      await p.evaluate(()=>scrollTo(0,0));
      if(width===390){await p.screenshot({path:'.private/verification/ui/imported-home-viewport-390.png',fullPage:false});screenshots.push('.private/verification/ui/imported-home-viewport-390.png');}
      const screenshot='.private/verification/ui/imported-household-'+width+'.png';await p.screenshot({path:screenshot,fullPage:true});screenshots.push(screenshot);
      const shortControls = await p.locator('.history-workspace:visible .btn, .history-workspace:visible select, .history-workspace:visible summary').evaluateAll(nodes =>
        nodes.filter(node => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height < 44).length);
      check(shortControls === 0, `History controls meet 44px targets at ${width}px`);
      check(await p.locator('.history-matrix-wrap:visible').count() === (width > 700 ? 1 : 0), `Room breakdown uses the expected responsive presentation at ${width}px`);
      if (width < 700) {
        const row = p.locator('#history-bill-electricity:visible');
        const name = await row.locator('.category-name').boundingBox(), basis = await row.locator('.category-basis').boundingBox(), amount = await row.locator('.category-value').boundingBox();
        check(name.x < amount.x && basis.y >= name.y + name.height, `Category layout survives the uni-app link wrapper at ${width}px`);
      }
      await p.locator('#history-bill-water:visible').click();
      await p.locator('#history-category-total:visible').waitFor();
      check(await fits(), `Historical bill detail fits ${width}px`);
      await p.locator('#history-back:visible').click();
      await p.locator('#billing-period-picker:visible').waitFor();
      check(await p.locator('#billing-period-picker:visible').inputValue() === first.id, `Bill detail Back retains the selected period at ${width}px`);
      await go('/pages/attendance/index');
      check(await p.locator('.attendance-record:visible').count() === first.roster.length, `Owner sees all recorded attendance at ${width}px`);
      check(await fits(), `Historical attendance fits ${width}px`);
      check(await p.locator('.calendar-grid:visible').count() === 0, `Historical counts do not invent a calendar at ${width}px`);
      await go('/pages/index/index');
    }

    await p.setViewportSize({width:320,height:844});
    await p.locator('#history-bill-water:visible').click();await p.locator('#imported-edit-water-open:visible').click();
    const amount=p.locator('#imported-edit-water-amount input, input#imported-edit-water-amount').first();
    await amount.focus();await p.keyboard.press('Tab');
    check(await p.locator('#imported-edit-water-multiplier').evaluate(node=>node===document.activeElement||node.contains(document.activeElement)),'Imported money fields follow a usable keyboard order');
    await p.evaluate(()=>{window.__importedText=Array.from(document.querySelectorAll('body *')).map(node=>[node,node.style.fontSize,node.style.getPropertyPriority('font-size'),getComputedStyle(node).fontSize]);for(const[node,,,size]of window.__importedText)node.style.setProperty('font-size',parseFloat(size)*2+'px','important')});
    check(await fits(),'Imported correction form reflows at 320px with doubled text');
    check(await amount.evaluate(node=>node.clientHeight>=parseFloat(getComputedStyle(node).fontSize)),'Enlarged imported amount text is not vertically clipped');
    await p.screenshot({path:'.private/verification/ui/imported-correction-enlarged-320.png',fullPage:true});screenshots.push('.private/verification/ui/imported-correction-enlarged-320.png');
    await p.evaluate(()=>{for(const[node,size,priority]of window.__importedText)size?node.style.setProperty('font-size',size,priority):node.style.removeProperty('font-size');delete window.__importedText});
    await go('/pages/index/index');
    await p.setViewportSize({ width: 1440, height: 1000 });
    await p.locator('#logout:visible').click();
    await login(resident);
    check(await p.locator('#history-source-details:visible').count() === 0, 'Resident cannot see the private source disclosure');
    await go('/pages/attendance/index');
    await p.setViewportSize({ width: 320, height: 844 });
    const visibleIds = await p.locator('.attendance-entry:visible').evaluateAll(nodes => nodes.map(node => node.dataset.residentId));
    const expectedIds = first.roster.filter(person => residentIds.includes(person.id)).map(person => person.id);
    check(JSON.stringify(visibleIds.sort()) === JSON.stringify(expectedIds.sort()), 'Resident sees only their own historical attendance records');
    check(await fits(), 'Resident attendance fits 320px');
    check(errors.length === 0, 'No browser runtime errors during layout, keyboard and privacy checks');
    return { passed: checks.length, checks, screenshots };
  } finally { await context.close(); }
}

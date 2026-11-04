const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({headless:true,executablePath:'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1});
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await page.goto(pathToFileURL(path.join(__dirname,'owner-mobile-home-preview.html')).href);
    const frame = page.frameLocator('iframe');
    await frame.locator('.om-plot path').first().waitFor();
    assert.equal(await frame.locator('[data-total]').textContent(),'628.40');
    await frame.locator('#om-period').selectOption('4');
    assert.equal(await frame.locator('[data-total]').textContent(),'595.50');
    assert.equal(await frame.locator('[data-breakdown-period]').textContent(),'September');
    assert.match(await frame.locator('[data-comparison]').textContent(),/\+\$4\.10/);
    const listed = await frame.locator('.om-category strong').allTextContents();
    assert.equal(Math.round(listed.reduce((sum,value) => sum+Number(value.replace('$','')),0)*100),59550);
    await frame.locator('.om-plot').click({position:{x:35,y:90}});
    assert.equal(await frame.locator('#om-period').inputValue(),'0');
    assert.equal(await frame.locator('[data-total]').textContent(),'543.40');
    await frame.locator('#om-period').selectOption('5');
    assert.deepEqual(await frame.locator('.om-bottom-nav li>span:last-child').allTextContents(),['Overview','Bills','Attendance','Payments']);
    assert.equal(await frame.getByText('Split',{exact:true}).count(),0);
    assert.equal(await frame.getByText('Review split',{exact:true}).count(),0);
    assert.equal(await frame.getByText('Review settlement',{exact:true}).count(),1);
    await frame.getByRole('button',{name:'Open household menu',exact:true}).click();
    assert.equal(await frame.locator('.om-content').evaluate(element => element.inert),true);
    await frame.getByRole('dialog',{name:'Household menu'}).waitFor();
    assert.deepEqual(await frame.locator('.om-drawer nav li span').allTextContents(),['People & rooms','Household rules','Settings']);
    await page.waitForTimeout(250);
    await page.screenshot({path:path.join(__dirname,'owner-mobile-menu.png'),fullPage:true});
    await page.keyboard.press('Escape');
    assert.equal(await frame.locator('.om-content').evaluate(element => element.inert),false);
    assert.equal(await frame.getByRole('button',{name:'Open household menu',exact:true}).evaluate(element => element===document.activeElement),true);
    const widths = [320,390,736];
    for(const width of widths) {
      await page.setViewportSize({width,height:1000});
      await page.waitForTimeout(80);
      const layout = await frame.locator('#owner-mobile-concept').evaluate(root => {
        const phone = root.querySelector('.om-phone').getBoundingClientRect();
        const overflowing = [...root.querySelectorAll('.om-content *')].filter(element => {
          if(element.closest('svg') || element.classList.contains('om-sr') || !element.getClientRects().length) return false;
          const bounds=element.getBoundingClientRect();
          return bounds.left<phone.left-1 || bounds.right>phone.right+1;
        }).map(element => element.className);
        return {width:phone.width,height:phone.height,overflowing};
      });
      assert.deepEqual(layout.overflowing,[],`Overflow at ${width}px`);
      console.log(JSON.stringify({viewport:width,...layout}));
    }
    await page.setViewportSize({width:390,height:844});
    await frame.getByRole('button',{name:'Open household menu',exact:true}).evaluate(element => element.blur());
    await page.screenshot({path:path.join(__dirname,'owner-mobile-home.png'),fullPage:true});
    await page.emulateMedia({colorScheme:'dark'});
    await page.screenshot({path:path.join(__dirname,'owner-mobile-home-dark.png'),fullPage:true});
    assert.deepEqual(errors,[]);
    console.log('PASS: agreed navigation, settlement shortcut, period totals, category sum, menu, focus restoration, 320/390/736px layout, no runtime errors.');
  } finally {await browser.close();}
})().catch(error => {console.error(error);process.exitCode=1;});

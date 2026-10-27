<script>
export default {};
</script>
<style>
:root,page{--accent:#205d47;--accent-soft:#edf4ef;--ink:#20332f;--muted:#607169;--border:#dce4de;--surface:#f7f9f7;--danger:#a33227;background:#fafbf9;color:var(--ink);font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;font-size:15px;line-height:1.5}
*{box-sizing:border-box}body{margin:0}button,input,textarea,select{font:inherit}button{cursor:pointer}button::after{border:0}button:disabled{cursor:not-allowed;opacity:.5}button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible,[tabindex]:focus-visible{outline:3px solid #5d9279;outline-offset:3px}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}strong{font-weight:650}
h1{font-size:28px;line-height:1.2;letter-spacing:-.6px;font-weight:700;margin:0}h2{font-size:19px;line-height:1.4;font-weight:650;margin:0 0 12px}h3{font-size:16px;line-height:1.4;font-weight:650;margin:0 0 12px}p{margin:10px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}input{min-width:0}
.eyebrow{display:block;font-size:12px;font-weight:650;letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:8px}.muted{color:var(--muted);font-size:14px;line-height:1.6}.small{font-size:12px}.actions{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;max-width:100%;padding:10px 16px;margin:0;border:1px solid var(--border);border-radius:7px;background:white;color:var(--ink);font-size:14px;font-weight:600;line-height:1.5;text-align:center;white-space:normal}
.field{display:block;font-size:13px;font-weight:600;line-height:1.5;min-width:0;margin:0 0 16px}.field>input,.field>textarea,.field>select,.field .uni-input-wrapper{font-weight:400}.field>input,.field>textarea,.field>select{display:block;width:100%;height:44px;line-height:22px;padding:10px 12px;border:1px solid #aebfb4;border-radius:6px;background:#fff;color:var(--ink);font-size:15px;margin-top:6px}.field>textarea{height:90px;resize:vertical}.field input .uni-input-input{height:100%}.field>text{display:block}
.badge{display:inline-flex;align-items:center;max-width:100%;border-radius:4px;background:var(--accent-soft);color:var(--accent);padding:3px 8px;font-size:12px;font-weight:600;line-height:1.5;white-space:normal}.error{display:block;border:1px solid #efd1cb;border-radius:8px;color:#8f2a21;background:#fff4f1;padding:12px 16px;font-size:14px;line-height:1.5;overflow-wrap:anywhere}.notice{display:block;border:1px solid #c9dfd0;border-radius:8px;color:var(--accent);background:#eff7f0;padding:12px 16px;font-size:14px;line-height:1.5}
details>summary{cursor:pointer;min-height:44px;display:list-item;padding:10px 0;font-size:14px;color:var(--accent)}details[open]>summary{margin-bottom:12px}.p-datepicker .p-datepicker-prev,.p-datepicker .p-datepicker-next,.p-datepicker .p-datepicker-month,.p-datepicker .p-datepicker-year{min-width:44px;min-height:44px}
@media(max-width:600px){h1{font-size:25px}}
@media(max-width:959px){
  input,textarea,select,.uni-input-input,.uni-textarea-textarea{font-size:16px!important}
  html uni-input{height:auto!important;min-height:44px;line-height:1.5!important}
  html .uni-input-wrapper{height:auto!important;min-height:1.5em}
  html .uni-input-input{height:1.5em!important;line-height:1.5!important}
  html select{height:auto!important;min-height:calc(1.5em + 22px);line-height:1.5}
  html{scroll-padding-bottom:157px}
  html[data-phone-keyboard="open"]{scroll-padding-bottom:112px}
  input,textarea,select,[tabindex]{scroll-margin-block:24px}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;animation:none!important;transition:none!important}}
</style>

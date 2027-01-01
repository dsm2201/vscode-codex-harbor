"use strict";
// Narrow entry point for the knowledge reader in both the editor and the
// standalone server. The VSIX build also bundles it into the portable lib/.
const {createStore,detectSecret}=require("../skills/lib/store");
const {settings}=require("../skills/lib/preferences");
const {parse,contextFile,readDecisions}=require("../skills/lib/knowledge");
module.exports={createStore,detectSecret,settings,parse,contextFile,readDecisions};

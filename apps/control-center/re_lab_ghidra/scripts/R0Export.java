// Fixed trusted export script for official Ghidra Headless Analyzer.
// No scripts, paths, code, or commands are accepted from a model.
// @category AI_NATION
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.util.headless.HeadlessScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressIterator;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import com.google.gson.Gson;
import java.util.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;

public class R0Export extends HeadlessScript {
    private Map<String,Object> row(Object... pairs) {
        Map<String,Object> r=new LinkedHashMap<>();
        for(int i=0;i<pairs.length;i+=2)r.put((String)pairs[i],pairs[i+1]);
        return r;
    }
    private String addr(Address a) { return a.toString().toLowerCase(Locale.ROOT); }
    public void run() throws Exception {
        String[] args=getScriptArgs();
        if(args.length!=3)throw new IllegalArgumentException("fixed operation/output/address required");
        Map<String,Object> result=new LinkedHashMap<>();
        if(analysisTimeoutOccurred())result.put("error","AUTO_ANALYSIS_TIMEOUT");
        else if(args[0].equals("decompile")) {
            Function f=currentProgram.getFunctionManager().getFunctionAt(toAddr(args[2]));
            if(f==null)throw new IllegalArgumentException("exact function entry required");
            DecompInterface d=new DecompInterface();
            try {
                if(!d.openProgram(currentProgram))throw new IllegalStateException("decompiler open failed");
                DecompileResults code=d.decompileFunction(f,25,monitor);
                if(!code.decompileCompleted())throw new IllegalStateException("decompilation failed: "+code.getErrorMessage());
                result.put("address",addr(f.getEntryPoint()));result.put("code",code.getDecompiledFunction().getC());
            } finally { d.dispose(); }
        } else if(args[0].equals("index")) {
            result.put("schema",1);
            result.put("program",row("processor",currentProgram.getLanguage().getProcessor().toString(),"language",currentProgram.getLanguageID().toString(),"endianness",currentProgram.getLanguage().isBigEndian()?"big":"little","image_base",addr(currentProgram.getImageBase()),"format",currentProgram.getExecutableFormat()));
            ArrayList<Object> functions=new ArrayList<>(),symbols=new ArrayList<>(),strings=new ArrayList<>(),references=new ArrayList<>();
            FunctionIterator fs=currentProgram.getFunctionManager().getFunctions(true);
            while(fs.hasNext()){monitor.checkCancelled();Function f=fs.next();functions.add(row("address",addr(f.getEntryPoint()),"name",f.getName()));if(functions.size()>100000)throw new IllegalStateException("function index bound");}
            SymbolIterator ss=currentProgram.getSymbolTable().getAllSymbols(true);
            while(ss.hasNext()){monitor.checkCancelled();Symbol s=ss.next();symbols.add(row("address",addr(s.getAddress()),"name",s.getName()));if(symbols.size()>100000)throw new IllegalStateException("symbol index bound");}
            DataIterator ds=currentProgram.getListing().getDefinedData(true);
            while(ds.hasNext()){monitor.checkCancelled();Data d=ds.next();Object v=d.getValue();if(v instanceof String)strings.add(row("address",addr(d.getAddress()),"text",v.toString()));if(strings.size()>100000)throw new IllegalStateException("string index bound");}
            AddressIterator addresses=currentProgram.getReferenceManager().getReferenceSourceIterator(currentProgram.getMemory(),true);
            while(addresses.hasNext()){
                monitor.checkCancelled();Address a=addresses.next();
                for(Reference ref:currentProgram.getReferenceManager().getReferencesFrom(a)){
                    Function caller=currentProgram.getFunctionManager().getFunctionContaining(a);
                    Function callee=ref.getReferenceType().isCall()?currentProgram.getFunctionManager().getFunctionAt(ref.getToAddress()):null;
                    references.add(row("from",addr(a),"to",addr(ref.getToAddress()),"kind",ref.getReferenceType().toString(),"caller",caller==null?null:addr(caller.getEntryPoint()),"callee",callee==null?null:addr(callee.getEntryPoint())));
                    if(references.size()>200000)throw new IllegalStateException("reference index bound");
                }
            }
            result.put("functions",functions);result.put("symbols",symbols);result.put("strings",strings);result.put("references",references);result.put("decompiled",new LinkedHashMap<String,String>());
            result.put("limitations",Arrays.asList("Derived static analysis; not a verified device finding.","Only defined strings and established direct call references are indexed; indirect calls may remain unresolved."));
        } else throw new IllegalArgumentException("operation refused");
        Files.write(Paths.get(args[1]),new Gson().toJson(result).getBytes(StandardCharsets.UTF_8));
    }
}

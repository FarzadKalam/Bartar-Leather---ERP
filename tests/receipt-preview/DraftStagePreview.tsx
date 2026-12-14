import ProductionStagesField from '../../components/ProductionStagesField';
export default function DraftStagePreview() {
  return <div dir="rtl"><ProductionStagesField recordId="test-order" moduleId="production_orders" compact orderStatus="pending" draftStages={['برش اول','برش لیزر','لویس','بسته‌بندی'].map((name,index)=>({id:`stage-${index+1}`,name,sort_order:(index+1)*10}))} /></div>;
}

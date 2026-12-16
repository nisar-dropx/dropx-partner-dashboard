"use client";

import { useEffect, useMemo, useState } from "react";
import { vehiclePaymentPolicy } from "@/lib/vehicle-payment";
import { VehiclePaymentFields } from "@/components/vehicle-payment-fields";
import { PaymentCostSummary } from "./payment-cost-summary";
import { estimatedShipments } from "@/lib/expense-variance";
import { AdhocReasonSelector } from "./adhoc-reason-selector";
import { PaymentVolumeContext } from "./payment-volume-context";
import { PaymentTrackingInput } from "./payment-tracking-input";
import { isPaymentTrackingQuestion } from "@/lib/payment-shipment-count";
import { AdhocDeliveryFields } from "./adhoc-delivery-fields";
import { AdhocDaFields } from "./adhoc-da-fields";
import { normalizeDeliveryIdentityPolicy, type DeliveryIdentityPolicy } from "@/lib/adhoc-delivery-identity";
import { AutoGrowTextarea } from "@/components/auto-grow-textarea";
import { PaymentContactPicker } from "@/components/payment-contact-picker";
import { SearchableSelect, type SearchableSelectOption } from "@/components/searchable-select";
import { ExpenseSubmissionProgress } from "./expense-submission-progress";
import { SubmitButton } from "@/components/submit-button";
import { paymentFileAccept, paymentFileGroupLabels } from "@/lib/payment-file-types";
import type { UserPaymentContact } from "@/lib/payment-contacts";
import { PAYMENT_MODES, normalizePaymentModes, type PaymentMode } from "@/lib/payment-modes";
import { paymentQuestionDateBounds } from "@/lib/payment-question-date-rules";

type PaymentQuestion = {
  id: string;
  question_text: string;
  answer_type: string;
  dropdown_options: string | null;
  is_required: boolean;
  date_rule?: string | null;
  date_days?: number | null;
};

type PaymentHead = {
  id: string;
  code: string;
  name: string;
  requires_supporting_document: boolean;
  request_expense_approval?: boolean | null;
  expense_approval_threshold?: number | null;
  supported_payment_modes?: PaymentMode[] | null;
  delivery_identity_policy?: DeliveryIdentityPolicy | null;
  payment_head_questions: PaymentQuestion[];
};

type PaymentRequestFormProps = {
  action: (formData: FormData) => void;
  amountLabel?: string;
  headOptions: SearchableSelectOption[];
  heads: PaymentHead[];
  locationOptions: SearchableSelectOption[];
  savedContacts?: UserPaymentContact[];
  showBankDetails?: boolean;
  expenseSubmissionId?: string;
  submitLabel?: string;
};

function inputForQuestion(question: PaymentQuestion, disabled = false, onValueChange?: (value: string) => void) {
  const syncValue = (event: { currentTarget: { value: string } }) => onValueChange?.(event.currentTarget.value);
  const name = `answers[${question.id}]`;
  if (isPaymentTrackingQuestion(question)) return <PaymentTrackingInput name={name} required={question.is_required} disabled={disabled} onValueChange={onValueChange} />;
  if (question.answer_type === "dropdown") {
    const options = (question.dropdown_options ?? "")
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
    return (
      <select className="field" disabled={disabled} name={name} required={question.is_required} onChange={syncValue}>
        <option value="">Select</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  }
  if (question.answer_type === "textarea") {
    return <AutoGrowTextarea disabled={disabled} name={name} required={question.is_required} rows={3} onChange={syncValue} />;
  }
  if (question.answer_type === "yes_no") {
    return (
      <select className="field" disabled={disabled} name={name} required={question.is_required} onChange={syncValue}>
        <option value="">Select</option>
        <option value="Yes">Yes</option>
        <option value="No">No</option>
      </select>
    );
  }
  if (question.answer_type === "file") {
    return (
      <>
        <input
          accept={paymentFileAccept(question.dropdown_options)}
          className="field"
          disabled={disabled}
          multiple
          name={`files[${question.id}]`}
          required={question.is_required}
          type="file"
        />
        <span className="helper-text">{question.is_required ? "Upload up to 3 files." : "Optional · upload up to 3 files."} Allowed: {paymentFileGroupLabels(question.dropdown_options).join(", ")}</span>
      </>
    );
  }
  const dateBounds = question.answer_type === "date" ? paymentQuestionDateBounds(question) : null;
  return (
    <>
    <input
      className="field"
      disabled={disabled}
      name={name}
      onChange={syncValue}
      onInput={syncValue}
      required={question.is_required}
      step={question.answer_type === "number" ? (/^estimated shipments$/i.test(question.question_text.trim()) ? "1" : "0.01") : undefined}
      type={question.answer_type === "number" ? "number" : question.answer_type === "date" ? "date" : "text"}
      min={/^estimated shipments$/i.test(question.question_text.trim()) ? 1 : dateBounds?.min}
      max={dateBounds?.max}
    />
    {dateBounds?.helper ? <span className="helper-text">Allowed: {dateBounds.helper}</span> : null}
    </>
  );
}

export function PaymentRequestForm({
  action,
  amountLabel = "Amount",
  headOptions,
  heads,
  locationOptions,
  savedContacts = [],
  showBankDetails = true,
  expenseSubmissionId,
  submitLabel = "Submit request"
}: PaymentRequestFormProps) {
  const [volumeReason, setVolumeReason] = useState("");
  const [volumeDate, setVolumeDate] = useState("");
  const [costAnswers, setCostAnswers] = useState<Record<string,string>>({});
  const [selectedHeadId, setSelectedHeadId] = useState("");
  const [selectedLocationId, setSelectedLocationId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [paymentMode, setPaymentMode] = useState<PaymentMode>("account_transfer");
  const [bankAccountNo, setBankAccountNo] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [accountHolderName, setAccountHolderName] = useState("");
  const [contactNo, setContactNo] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [bankVerified, setBankVerified] = useState(false);
  const [bankVerificationMessage, setBankVerificationMessage] = useState("");
  const [bankVerifying, setBankVerifying] = useState(false);
  const [upiId, setUpiId] = useState("");
  const [upiVerified, setUpiVerified] = useState(false);
  const [upiVerifying, setUpiVerifying] = useState(false);
  const [upiAccountHolderName, setUpiAccountHolderName] = useState("");
  const [selectedBankContactId, setSelectedBankContactId] = useState("");
  const [selectedUpiContactId, setSelectedUpiContactId] = useState("");
  const [contacts, setContacts] = useState(savedContacts);
  const selectedHead = useMemo(() => heads.find((head) => head.id === selectedHeadId) ?? null, [heads, selectedHeadId]);
  const deliveryIdentityPolicy = normalizeDeliveryIdentityPolicy(selectedHead?.delivery_identity_policy);
  const supportedPaymentModes = useMemo(() => normalizePaymentModes(selectedHead?.supported_payment_modes), [selectedHead]);
  const bankContacts = useMemo(() => contacts.filter((contact) => contact.bank_account_no && contact.ifsc), [contacts]);
  const upiContacts = useMemo(() => contacts.filter((contact) => contact.upi_id), [contacts]);

  useEffect(() => {
    setContacts(savedContacts);
  }, [savedContacts]);

  function removeSavedContact(contactId: string) {
    setContacts((current) => current.filter((contact) => contact.id !== contactId));
  }
  const amount = Number(amountText);
  const hasAmount = amountText.trim().length > 0 && Number.isFinite(amount);
  const expenseApprovalThreshold = selectedHead?.expense_approval_threshold ?? null;
  const blockedByExpenseApproval = showBankDetails && Boolean(selectedHead?.request_expense_approval) && (
    expenseApprovalThreshold == null || (hasAmount && amount > Number(expenseApprovalThreshold))
  );
  const isOnlinePayment = showBankDetails && paymentMode === "online_payment";
  const isUpiPayment = showBankDetails && paymentMode === "upi_payment";

  useEffect(() => {
    const firstSupportedMode = supportedPaymentModes[0];
    if (firstSupportedMode && !supportedPaymentModes.includes(paymentMode)) setPaymentMode(firstSupportedMode);
  }, [paymentMode, supportedPaymentModes]);

  async function verifyBankAccount() {
    const savedContact = bankContacts.find((contact) =>
      contact.bank_account_no?.toUpperCase() === bankAccountNo.toUpperCase() &&
      contact.ifsc?.toUpperCase() === ifsc.toUpperCase()
    );
    if (savedContact) {
      setSelectedBankContactId(savedContact.id);
      setAccountHolderName(savedContact.account_holder_name);
      setContactNo(savedContact.contact_no ?? contactNo);
      setContactEmail(savedContact.email ?? contactEmail);
      setBankVerified(true);
      setBankVerificationMessage("Verified account found in Contacts. No API call required.");
      return;
    }
    setBankVerifying(true);
    setBankVerificationMessage("");
    try {
      const response = await fetch("/api/payments/bank-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bankAccountNo, ifsc, contactNo, email: contactEmail })
      });
      const result = await response.json();
      if (!response.ok || !result.verified) throw new Error(result.error || result.message || "Bank verification failed.");
      setAccountHolderName(result.accountHolderName || "");
      setBankVerified(true);
      setBankVerificationMessage(result.source === "contact" ? "Verified account found in Contacts." : "Bank account verified.");
    } catch (error) {
      setBankVerified(false);
      setBankVerificationMessage(error instanceof Error ? error.message : "Bank verification failed.");
    } finally {
      setBankVerifying(false);
    }
  }

  function invalidateBankVerification() {
    setSelectedBankContactId("");
    setBankVerified(false);
    setBankVerificationMessage("");
  }

  async function verifyUpiId() {
    const savedContact = upiContacts.find((contact) => contact.upi_id?.toLowerCase() === upiId.toLowerCase());
    if (savedContact) {
      setSelectedUpiContactId(savedContact.id);
      setUpiAccountHolderName(savedContact.account_holder_name);
      setContactNo(savedContact.contact_no ?? contactNo);
      setContactEmail(savedContact.email ?? contactEmail);
      setUpiVerified(true);
      setBankVerificationMessage("Verified UPI ID found in Contacts. No API call required.");
      return;
    }
    setUpiVerifying(true);
    setBankVerificationMessage("");
    try {
      const response = await fetch("/api/payments/upi-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upiId, contactNo, email: contactEmail })
      });
      const result = await response.json();
      if (!response.ok || !result.verified) throw new Error(result.error || result.message || "UPI verification failed.");
      setUpiAccountHolderName(result.accountHolderName || "");
      setUpiVerified(true);
      setBankVerificationMessage(result.source === "contact" ? "Verified UPI ID found in Contacts." : "UPI ID verified.");
    } catch (error) {
      setUpiVerified(false);
      setBankVerificationMessage(error instanceof Error ? error.message : "UPI verification failed.");
    } finally {
      setUpiVerifying(false);
    }
  }

  function selectBankContact(contactId: string) {
    setSelectedBankContactId(contactId);
    const contact = bankContacts.find((item) => item.id === contactId);
    if (!contact) {
      setBankVerified(false);
      setBankVerificationMessage("");
      return;
    }
    setBankAccountNo(contact.bank_account_no ?? "");
    setIfsc(contact.ifsc ?? "");
    setAccountHolderName(contact.account_holder_name);
    setContactNo(contact.contact_no ?? "");
    setContactEmail(contact.email ?? "");
    setBankVerified(true);
    setBankVerificationMessage("Verified bank contact selected.");
  }

  function selectUpiContact(contactId: string) {
    setSelectedUpiContactId(contactId);
    const contact = upiContacts.find((item) => item.id === contactId);
    if (!contact) {
      setUpiVerified(false);
      setBankVerificationMessage("");
      return;
    }
    setUpiId(contact.upi_id ?? "");
    setUpiAccountHolderName(contact.account_holder_name);
    setContactNo(contact.contact_no ?? "");
    setContactEmail(contact.email ?? "");
    setUpiVerified(true);
    setBankVerificationMessage("Verified UPI contact selected.");
  }

  return (
    <form action={action} className="panel-body" encType="multipart/form-data">
      <div className="form-grid three">
        <label>
          Location
          <SearchableSelect value={selectedLocationId} name="location_id" options={locationOptions} placeholder="Select location" required onValueChange={setSelectedLocationId} />
        </label>
        <label>
          Payment Head
          <SearchableSelect value={selectedHeadId} name="payment_head_id" options={headOptions} placeholder="Select payment head" required onValueChange={(id) => { setSelectedHeadId(id); setVolumeDate(""); setVolumeReason(""); setCostAnswers({}); }} />
        </label>
        <label>
          {amountLabel}
          <input className="field" min="0" name="amount" onChange={(event) => setAmountText(event.target.value)} placeholder="0.00" required step="0.01" type="number" value={amountText} />
        </label>
      </div>
      {vehiclePaymentPolicy(selectedHead?.code) ? <VehiclePaymentFields headCode={selectedHead!.code} key={`${selectedLocationId}:${selectedHeadId}`} locationId={selectedLocationId} actual={showBankDetails} /> : null}
      {blockedByExpenseApproval ? <p className="payment-form-warning" role="alert">Required Expense Approval</p> : null}
      {blockedByExpenseApproval && deliveryIdentityPolicy !== "none" ? <p className="subtle">After approval, use Submit payment details to record who performed the deliveries and the ID used.</p> : null}
      {showBankDetails && deliveryIdentityPolicy === "legacy_adhoc_da" ? <AdhocDaFields key={`${selectedLocationId}:${selectedHeadId}`} locationId={selectedLocationId} /> : null}
      {showBankDetails && deliveryIdentityPolicy !== "none" && deliveryIdentityPolicy !== "legacy_adhoc_da" ? <AdhocDeliveryFields key={`${selectedLocationId}:${selectedHeadId}`} locationId={selectedLocationId} policy={deliveryIdentityPolicy} /> : null}
      {showBankDetails ? (
        <>
          <div className="payment-mode-switch" role="radiogroup" aria-label="Payment mode">
            {PAYMENT_MODES.filter((option) => supportedPaymentModes.includes(option.value)).map((option) => (
              <label key={option.value} className={paymentMode === option.value ? "active" : undefined}>
                <input
                  checked={paymentMode === option.value}
                  disabled={blockedByExpenseApproval}
                  name="payment_mode"
                  onChange={() => setPaymentMode(option.value)}
                  type="radio"
                  value={option.value}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
          {isOnlinePayment ? (
            <div className="form-grid two">
              <label>
                Payment Portal *
                <input className="field" disabled={blockedByExpenseApproval} name="payment_portal" required />
              </label>
              <label>
                Reference ID / Service Number / Consumer ID
                <input className="field" disabled={blockedByExpenseApproval} name="payment_reference" placeholder="Optional" />
              </label>
              <label>
                Contact No
                <input className="field" disabled={blockedByExpenseApproval} name="contact_no" onChange={(event) => setContactNo(event.target.value)} placeholder="Optional" type="tel" value={contactNo} />
              </label>
              <label>
                Email
                <input className="field" disabled={blockedByExpenseApproval} name="email" onChange={(event) => setContactEmail(event.target.value)} placeholder="Optional" type="email" value={contactEmail} />
              </label>
            </div>
          ) : isUpiPayment ? (
            <div className="form-grid three">
              <div className="span-3">
                <PaymentContactPicker contacts={upiContacts} disabled={blockedByExpenseApproval} mode="upi" onDeleted={removeSavedContact} onValueChange={selectUpiContact} selectedId={selectedUpiContactId} />
              </div>
              <label>
                UPI ID *
                <span className="field-with-action">
                  <input className="field" disabled={blockedByExpenseApproval} name="upi_id" onChange={(event) => { setUpiId(event.target.value.replace(/\s/g, "").toLowerCase()); setSelectedUpiContactId(""); setUpiVerified(false); setBankVerificationMessage(""); }} required placeholder="name@bank" value={upiId} />
                  <button className="button secondary compact" disabled={blockedByExpenseApproval || upiVerifying || !upiId || upiVerified} onClick={verifyUpiId} type="button">{upiVerifying ? "Verifying..." : upiVerified ? "Verified" : "Verify"}</button>
                </span>
                {bankVerificationMessage ? <span className={upiVerified ? "verification-message success" : "verification-message error"}>{bankVerificationMessage}</span> : null}
              </label>
              <label>
                Account Holder Name *
                <input className="field" disabled={upiVerified} name={upiVerified ? undefined : "upi_account_holder_name"} onChange={(event) => setUpiAccountHolderName(event.target.value)} required value={upiAccountHolderName} />
                {upiVerified ? <input name="upi_account_holder_name" type="hidden" value={upiAccountHolderName} /> : null}
                <input name="upi_verified" type="hidden" value={upiVerified ? "1" : "0"} />
              </label>
              <label>
                Contact No
                <input className="field" disabled={blockedByExpenseApproval} name="contact_no" onChange={(event) => setContactNo(event.target.value)} placeholder="Optional" type="tel" value={contactNo} />
              </label>
              <label>
                Email
                <input className="field" disabled={blockedByExpenseApproval} name="email" onChange={(event) => setContactEmail(event.target.value)} placeholder="Optional" type="email" value={contactEmail} />
              </label>
            </div>
          ) : (
            <div className="form-grid three">
              <div className="span-3">
                <PaymentContactPicker contacts={bankContacts} disabled={blockedByExpenseApproval} mode="bank" onDeleted={removeSavedContact} onValueChange={selectBankContact} selectedId={selectedBankContactId} />
              </div>
              <label>
                Bank Account No *
                <input className="field" disabled={blockedByExpenseApproval} name="bank_account_no" onChange={(event) => { setBankAccountNo(event.target.value.toUpperCase()); invalidateBankVerification(); }} required value={bankAccountNo} />
              </label>
              <label>
                IFSC *
                <span className="field-with-action">
                  <input className="field" disabled={blockedByExpenseApproval} name="ifsc" onChange={(event) => { setIfsc(event.target.value.toUpperCase()); invalidateBankVerification(); }} required value={ifsc} />
                  <button className="button secondary compact" disabled={blockedByExpenseApproval || bankVerifying || !bankAccountNo || !ifsc} onClick={verifyBankAccount} type="button">{bankVerifying ? "Verifying..." : bankVerified ? "Verified" : "Verify"}</button>
                </span>
                {bankVerificationMessage ? <span className={bankVerified ? "verification-message success" : "verification-message error"}>{bankVerificationMessage}</span> : null}
              </label>
              <label>
                Acc Holder Name *
                <input className="field" disabled={bankVerified} name={bankVerified ? undefined : "account_holder_name"} onChange={(event) => setAccountHolderName(event.target.value)} required value={accountHolderName} />
                {bankVerified ? <input name="account_holder_name" type="hidden" value={accountHolderName} /> : null}
                <input name="bank_verified" type="hidden" value={bankVerified ? "1" : "0"} />
              </label>
              <label>
                Contact No
                <input className="field" disabled={blockedByExpenseApproval} name="contact_no" onChange={(event) => setContactNo(event.target.value)} placeholder="Optional" type="tel" value={contactNo} />
              </label>
              <label>
                Email
                <input className="field" disabled={blockedByExpenseApproval} name="email" onChange={(event) => setContactEmail(event.target.value)} placeholder="Optional" type="email" value={contactEmail} />
              </label>
            </div>
          )}
        </>
      ) : null}

      {selectedHead && selectedHead.code !== "VAN_FUEL" ? <PaymentCostSummary estimate={hasAmount ? amount : null} shipments={estimatedShipments(selectedHead.payment_head_questions.map(q => ({ answer_value: costAnswers[q.id] ?? null, payment_head_questions: q })))} /> : null}
      {selectedHead?.code === "VAN_ADHOC" && volumeReason.trim().toLowerCase() === "high volume" ? <PaymentVolumeContext key={`${selectedLocationId}:${volumeDate}`} locationId={selectedLocationId} date={volumeDate} /> : null}

      {selectedHead?.payment_head_questions.length ? (
        <>
          <div className="section-divider" />
          <div className="form-grid three" key={selectedHead.id}>
            {selectedHead.payment_head_questions.map((question) => {
              const questionLabel = question.question_text.toLowerCase();
              const isWideField = question.answer_type === "textarea" || questionLabel.includes("mail subject") || questionLabel.includes("subject");
              return (
                <label key={question.id} className={isWideField ? "span-3" : undefined}>
                  {question.question_text}{question.is_required ? " *" : ""}
                  <input type="hidden" name="question_ids" value={question.id} />
                  {selectedHead.code === "VAN_ADHOC" && /reason.*(?:adhoc|ad hoc).*deployment/i.test(question.question_text) ? <AdhocReasonSelector name={`answers[${question.id}]`} location={selectedLocationId} date={volumeDate} onChange={setVolumeReason} /> : inputForQuestion(question, blockedByExpenseApproval, (value) => {
                    setCostAnswers(old => ({ ...old, [question.id]: value }));
                    if (/^deployment date$/i.test(question.question_text.trim())) setVolumeDate(value);
                    if (/reason.*(?:adhoc|ad hoc).*deployment/i.test(question.question_text)) setVolumeReason(value);
                  })}
                </label>
              );
            })}
          </div>
        </>
      ) : null}

      <div className="section-divider" />
      <div className="form-grid two">
        <label className="span-2">
          Remarks
          <textarea className="field" disabled={blockedByExpenseApproval} name="remarks" rows={3} />
        </label>
      </div>

      <div className="form-actions">
        {expenseSubmissionId ? <ExpenseSubmissionProgress id={expenseSubmissionId} /> : null}
        <SubmitButton
          pendingText={expenseSubmissionId ? "Submitting expense…" : undefined}
          disabled={!heads.length || !locationOptions.length || blockedByExpenseApproval}
          disabledText={blockedByExpenseApproval ? "Required Expense Approval" : !heads.length ? "Add payment head first" : "Add location first"}
        >
          {submitLabel}
        </SubmitButton>
      </div>
    </form>
  );
}

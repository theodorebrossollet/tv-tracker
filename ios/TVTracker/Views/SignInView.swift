import SwiftUI

struct SignInView: View {
    let session: Session
    let site: URL

    @State private var nickname = ""
    @State private var password = ""
    @State private var error: String?
    @State private var isSigningIn = false
    @FocusState private var focus: Field?

    private enum Field { case nickname, password }

    init(session: Session, site: URL) {
        self.session = session
        self.site = site
    }

    private var canSubmit: Bool {
        !isSigningIn && !password.isEmpty
            && !nickname.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text("Sign in")
                    .font(.screenTitle)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.bottom, 8)

                field("Nickname") {
                    TextField("", text: $nickname)
                        .textContentType(.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.next)
                        .focused($focus, equals: .nickname)
                        .onSubmit { focus = .password }
                        .accessibilityLabel("Nickname")
                }

                field("Password") {
                    SecureField("", text: $password)
                        .textContentType(.password)
                        .submitLabel(.go)
                        .focused($focus, equals: .password)
                        .onSubmit(submit)
                        .accessibilityLabel("Password")
                }

                if let message = error ?? session.notice {
                    Text(message)
                        .font(.subheadline)
                        .foregroundStyle(Theme.danger)
                        .isAnnounced(message)
                }

                Button(action: submit) {
                    Text(isSigningIn ? "Signing in…" : "Sign in")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Theme.onAccent)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(Theme.accent, in: .capsule)
                }
                .buttonStyle(.plain)
                .disabled(!canSubmit)
                .opacity(canSubmit ? 1 : 0.5)
                .padding(.top, 8)

                Link(destination: site.appending(path: "login/code")) {
                    Text("Forgot your password? Use your account code on the website")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 72)
        }
        .scrollDismissesKeyboard(.interactively)
        .sensoryFeedback(trigger: error) { _, error in error == nil ? nil : .error }
        .scrollBounceBehavior(.basedOnSize)
    }

    private func field(_ label: String, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Theme.muted)
                .accessibilityHidden(true)
            input()
                .padding(.horizontal, 14)
                .frame(minHeight: 50)
                .background(Theme.surface, in: .rect(cornerRadius: 14))
        }
    }

    private func submit() {
        guard canSubmit else { return }
        focus = nil
        error = nil
        isSigningIn = true
        Task {
            defer { isSigningIn = false }
            do {
                try await session.signIn(nickname: nickname, password: password)
            } catch let failure as APIError {
                error = failure.message
            } catch {
                self.error = "This iPhone couldn't save the sign-in. Try again."
            }
        }
    }
}
